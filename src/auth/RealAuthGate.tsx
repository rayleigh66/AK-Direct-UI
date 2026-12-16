import React, { useEffect, useRef, useState } from 'react';
import { LockKeyhole, LogOut, ShieldCheck } from 'lucide-react';
import {
  beginLogin,
  changePassword,
  dismissPasswordReminder,
  getSessionState,
  logout,
  recoverMfa,
  saveCustomerLocale,
  startMfaEnrollment,
  verifyMfa,
  verifyMfaEnrollment,
  type AuthUserDto,
  type MfaEnrollStartResult,
  type MfaStateDto,
  type MfaVerifyResult,
} from './api';
import { RealWorkspace } from '../real/RealWorkspace';
import { CustomerLanguageProvider, CustomerLanguageSelect } from '../i18n/customerLanguage';
import { customerText, normalizeCustomerLocale, type CustomerLocale } from '../i18n/customerMessages';
import { customerErrorMessage } from '../i18n/customerErrors';
import { BrandLockup } from '../components/BrandLockup';
import {
  MfaChallengeScreen,
  MfaEnrollScreen,
  RecoveryCodesScreen,
  authText,
} from '../real/components/v1Ops/MfaScreens';
import { securityText } from '../real/components/v1Ops/customerSecurityMessages';
import { errorCode, errorDetails, opsErrorMessage } from '../real/components/v1Ops/errors';

/**
 * Sign-in gate for the real backend (P02.1/P02.2/P09).
 *
 * Flow: password → (internal mandatory / customer optional) second factor:
 *   - verify an existing TOTP enrollment (`mfa-challenge`),
 *   - or complete first-time enrollment and save the one-time recovery codes
 *     (`mfa-enroll` → `recovery-codes`),
 * then the skippable first-login password reminder (P02.1) and the workspace.
 * Four-language customer UX, account-scoped language preference and the
 * read-only admin preview behaviour remain unchanged.
 */

type Phase =
  | 'login'
  | 'mfa-challenge'
  | 'mfa-enroll'
  | 'recovery-codes'
  | 'password-reminder'
  | 'workspace';

function needsPasswordReminder(user: AuthUserDto): boolean {
  return Boolean(user.mustChangePassword) && !user.passwordReminderDismissed;
}

/** Internal accounts sign in with their work email; customers with AK usernames. */
function looksLikeInternalUsername(value: string): boolean {
  return value.includes('@');
}

const inputClass =
  'w-full h-11 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#ff681e]';

export const RealAuthGate: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>('login');
  const [user, setUser] = useState<AuthUserDto | null>(null);
  const [mfa, setMfa] = useState<MfaStateDto | null>(null);
  const [pendingMfa, setPendingMfa] = useState<MfaStateDto | null>(null);
  const [pendingIsInternal, setPendingIsInternal] = useState(false);
  const [pendingPreferredLocale, setPendingPreferredLocale] = useState<CustomerLocale | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [enrollment, setEnrollment] = useState<MfaEnrollStartResult | null>(null);
  const [enrollLoading, setEnrollLoading] = useState(false);
  const [enrollError, setEnrollError] = useState('');
  const [loginError, setLoginError] = useState('');
  const [mfaError, setMfaError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [loginLocale, setLoginLocale] = useState<CustomerLocale>(() => {
    try {
      return normalizeCustomerLocale(localStorage.getItem('aoking.login.locale'));
    } catch {
      return 'en';
    }
  });
  const [localeBusy, setLocaleBusy] = useState(false);
  const [localeError, setLocaleError] = useState(false);
  const localeRequest = useRef(false);

  const internalUser = user?.type === 'internal';
  const pendingScreen = phase === 'mfa-challenge' || phase === 'mfa-enroll' || phase === 'recovery-codes';
  const internal = internalUser || (pendingScreen && pendingIsInternal);
  const locale: CustomerLocale = internalUser
    ? 'en'
    : user
      ? // P02.2 F4: a new account without a saved preference keeps the
        // language chosen on the sign-in page; an existing account preference
        // still wins, and explicit changes still write the account preference.
        normalizeCustomerLocale(user.preferredLocale ?? loginLocale)
      : pendingScreen && pendingPreferredLocale
        ? pendingPreferredLocale
        : loginLocale;
  const t = (english: string) => customerText(locale, english);

  const chooseLocale = async (next: CustomerLocale) => {
    if (internal || next === locale || localeRequest.current) return;
    setLocaleError(false);
    if (!user) {
      // Pending MFA / sign-in: device-level preference only; the account
      // preference is restored after authentication.
      setLoginLocale(next);
      setPendingPreferredLocale(null);
      try {
        localStorage.setItem('aoking.login.locale', next);
      } catch {
        /* preference is optional */
      }
      return;
    }
    const accountId = user.id;
    localeRequest.current = true;
    setLocaleBusy(true);
    try {
      const saved = await saveCustomerLocale(next, accountId);
      setUser(current =>
        current?.type === 'customer' && current.id === accountId
          ? { ...current, preferredLocale: saved.locale }
          : current
      );
    } catch {
      setLocaleError(true);
    } finally {
      localeRequest.current = false;
      setLocaleBusy(false);
    }
  };

  useEffect(() => {
    const before = document.documentElement.lang;
    if (user?.type !== 'internal') document.documentElement.lang = locale;
    return () => {
      document.documentElement.lang = before;
    };
  }, [locale, user?.type]);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  /* ----------------------------------------------------------------------- */
  /* Localized auth/MFA error mapping                                        */
  /* ----------------------------------------------------------------------- */

  const loginErrorText = (error: unknown, internalHint: boolean, loc: CustomerLocale): string => {
    const code = errorCode(error);
    if (code === 'invalid_credentials') {
      return authText(internalHint, loc, 'Invalid username or password.', '用户名或密码错误。');
    }
    if (code === 'rate_limited') {
      return authText(
        internalHint,
        loc,
        'Too many attempts. Please wait a few minutes and try again.',
        '尝试次数过多，请等待几分钟后重试。'
      );
    }
    if (code === 'session_expired' || code === 'authentication_required') {
      return authText(
        internalHint,
        loc,
        'Your session has expired. Please sign in again.',
        '会话已过期，请重新登录。'
      );
    }
    if (code === 'account_inactive' || code === 'customer_inactive' || code === 'company_inactive') {
      return internalHint
        ? authText(true, loc, 'The account is inactive.', '账户已停用。')
        : customerErrorMessage(error, loc, 'The request failed.');
    }
    if (internalHint) {
      return opsErrorMessage(error, (en, zh) => authText(true, 'en', en, zh ?? en));
    }
    return customerErrorMessage(error, loc, 'The request failed.');
  };

  const mfaErrorText = (
    error: unknown,
    bilingual: boolean,
    loc: CustomerLocale,
    method: 'totp' | 'recovery',
    stage: 'verify' | 'enroll' | 'start'
  ): string => {
    const code = errorCode(error);
    const label = (en: string, zh: string) => authText(bilingual, loc, en, zh);
    switch (code) {
      case 'invalid_mfa_code':
        return method === 'recovery'
          ? label('That recovery code is invalid or has already been used.', '恢复码无效或已被使用。')
          : label(
              'The verification code is incorrect or has expired. Please try again.',
              '验证码不正确或已过期，请重试。'
            );
      case 'mfa_enrollment_expired':
        return label(
          'This setup has expired. Reload the page to start again.',
          '本次设置已过期，请刷新页面重新开始。'
        );
      case 'rate_limited':
        return label(
          'Too many attempts. Please wait a few minutes and try again.',
          '尝试次数过多，请等待几分钟后重试。'
        );
      case 'mfa_required':
      case 'mfa_enrollment_required':
        return label('Two-step verification is required to continue.', '需要完成两步验证后才能继续。');
      case 'session_expired':
      case 'authentication_required':
        return label('Your session has expired. Please sign in again.', '会话已过期，请重新登录。');
      case 'mfa_already_enrolled':
        return label('Two-step verification is already enabled on this account.', '此账户已启用两步验证。');
      default:
        return stage === 'start'
          ? label('Setup could not be started. Please try again.', '无法开始设置，请重试。')
          : label('The verification failed. Please try again.', '验证失败，请重试。');
    }
  };

  const passwordErrorText = (error: unknown, bilingual: boolean, loc: CustomerLocale): string => {
    const code = errorCode(error);
    const requiredMin = Number(errorDetails(error).requiredMinLength);
    if (code === 'weak_password') {
      if (requiredMin === 12 || requiredMin === 15) {
        return bilingual
          ? authText(
              true,
              'en',
              requiredMin === 12 ? 'Password must be at least 12 characters.' : 'Password must be at least 15 characters.',
              requiredMin === 12 ? '密码至少需要 12 个字符。' : '未启用两步验证时，密码至少需要 15 个字符。'
            )
          : customerText(loc, requiredMin === 12 ? 'Password must be at least 12 characters.' : 'Password must be at least 15 characters.');
      }
      return bilingual
        ? authText(true, 'en', 'Password is not strong enough.', '密码强度不足。')
        : customerText(loc, 'Password is not strong enough.');
    }
    if (code === 'invalid_credentials') {
      return bilingual
        ? authText(true, 'en', 'Current password is incorrect.', '当前密码错误。')
        : customerText(loc, 'Current password is incorrect.');
    }
    if (code === 'rate_limited') {
      return bilingual
        ? authText(
            true,
            'en',
            'Too many attempts. Please wait a few minutes and try again.',
            '尝试次数过多，请等待几分钟后重试。'
          )
        : customerText(loc, 'Too many failed sign-in attempts. Try again later.');
    }
    if (bilingual) return opsErrorMessage(error, (en, zh) => authText(true, 'en', en, zh ?? en));
    return customerErrorMessage(error, loc, 'Password change failed.');
  };

  /* ----------------------------------------------------------------------- */
  /* MFA flow helpers                                                        */
  /* ----------------------------------------------------------------------- */

  const startEnrollment = async (opts: { bilingual: boolean; loc: CustomerLocale }) => {
    setEnrollment(null);
    setEnrollError('');
    setEnrollLoading(true);
    try {
      const started = await startMfaEnrollment();
      setEnrollment(started);
    } catch (error) {
      if (errorCode(error) === 'mfa_already_enrolled') {
        // Already enrolled in another tab: continue with verification.
        setPendingMfa(previous => ({
          ...(previous ?? { required: true, enrolled: true, verified: false }),
          required: true,
          enrolled: true,
          verified: false,
          state: 'verify_required',
        }));
        setPhase('mfa-challenge');
        setEnrollError('');
      } else {
        setEnrollError(mfaErrorText(error, opts.bilingual, opts.loc, 'totp', 'start'));
      }
    } finally {
      setEnrollLoading(false);
    }
  };

  const enterMfa = (nextMfa: MfaStateDto, usernameHint: string) => {
    setPendingMfa(nextMfa);
    setMfaError('');
    setEnrollError('');
    const inferredInternal =
      nextMfa.userType === 'internal'
        ? true
        : nextMfa.userType === 'customer'
          ? false
          : nextMfa.state === 'enrollment_required' || looksLikeInternalUsername(usernameHint);
    const nextLocale = inferredInternal
      ? 'en'
      : normalizeCustomerLocale(nextMfa.preferredLocale ?? loginLocale);
    setPendingIsInternal(inferredInternal);
    setPendingPreferredLocale(
      inferredInternal ? null : nextMfa.preferredLocale ? normalizeCustomerLocale(nextMfa.preferredLocale) : null
    );
    if (nextMfa.state === 'enrollment_required') {
      setPhase('mfa-enroll');
      void startEnrollment({ bilingual: inferredInternal, loc: nextLocale });
    } else {
      setPhase('mfa-challenge');
    }
  };

  const applyVerified = (
    result: MfaVerifyResult,
    opts: { fromEnroll: boolean; bilingual: boolean; loc: CustomerLocale }
  ) => {
    setMfaError('');
    setEnrollError('');
    setPasswordError('');
    // A recovery-code sign-in that requires rebinding the authenticator.
    if (!opts.fromEnroll && result.mfa?.state === 'enrollment_required') {
      setPendingMfa(result.mfa);
      setPhase('mfa-enroll');
      void startEnrollment({ bilingual: opts.bilingual, loc: opts.loc });
      return;
    }
    if (!result.user) {
      if (result.mfa) {
        const inferred = result.mfa.userType
          ? result.mfa.userType === 'internal'
          : result.mfa.state === 'enrollment_required' || opts.bilingual;
        setPendingMfa(result.mfa);
        setPendingIsInternal(inferred);
        if (result.mfa.state === 'enrollment_required') {
          setPhase('mfa-enroll');
          void startEnrollment({ bilingual: inferred, loc: opts.loc });
        } else {
          setPhase('mfa-challenge');
        }
      }
      return;
    }
    setUser(result.user);
    setMfa(result.mfa ?? null);
    setPendingMfa(null);
    setPendingPreferredLocale(null);
    if (opts.fromEnroll && result.recoveryCodes && result.recoveryCodes.length > 0) {
      setRecoveryCodes(result.recoveryCodes);
      setPhase('recovery-codes');
      return;
    }
    setRecoveryCodes([]);
    setPhase(needsPasswordReminder(result.user) ? 'password-reminder' : 'workspace');
  };

  const resetAuthState = () => {
    setUser(null);
    setMfa(null);
    setPendingMfa(null);
    setPendingIsInternal(false);
    setPendingPreferredLocale(null);
    setRecoveryCodes([]);
    setEnrollment(null);
    setEnrollLoading(false);
    setEnrollError('');
    setMfaError('');
    setPasswordError('');
    setPassword('');
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  };

  const backToLogin = async () => {
    setBusy(true);
    try {
      await logout();
    } catch {
      /* the pending cookie may already be gone; falling back to the form is safe */
    }
    resetAuthState();
    setLoginError('');
    setPhase('login');
    setBusy(false);
  };

  /* ----------------------------------------------------------------------- */
  /* Initial session restore                                                 */
  /* ----------------------------------------------------------------------- */

  useEffect(() => {
    let cancelled = false;
    getSessionState()
      .then(state => {
        if (cancelled) return;
        if (!state) {
          setPhase('login');
          return;
        }
        if (state.user) {
          setUser(state.user);
          setMfa(state.mfa ?? null);
          setPhase(needsPasswordReminder(state.user) ? 'password-reminder' : 'workspace');
          return;
        }
        if (state.mfa) enterMfa(state.mfa, '');
        else setPhase('login');
      })
      .catch(err => {
        if (cancelled) return;
        setLoginError(loginErrorText(err, false, loginLocale));
        setPhase('login');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ----------------------------------------------------------------------- */
  /* Handlers                                                                */
  /* ----------------------------------------------------------------------- */

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoginError('');
    setBusy(true);
    const internalHint = looksLikeInternalUsername(username.trim());
    try {
      const outcome = await beginLogin(username.trim(), password);
      // Existing account preference wins; a new account starts with the
      // sign-in page language (P02.2 F4) or English by default.
      setPassword('');
      setLocaleError(false);
      if (outcome.kind === 'authenticated') {
        setUser(outcome.user);
        setMfa(outcome.mfa ?? null);
        setPendingMfa(null);
        setPhase(needsPasswordReminder(outcome.user) ? 'password-reminder' : 'workspace');
      } else {
        enterMfa(outcome.mfa, username.trim());
      }
    } catch (err) {
      setLoginError(loginErrorText(err, internalHint, locale));
    } finally {
      setBusy(false);
    }
  };

  const handleMfaVerify = async (input: { code?: string; recoveryCode?: string }) => {
    const method: 'totp' | 'recovery' = input.recoveryCode ? 'recovery' : 'totp';
    setMfaError('');
    setBusy(true);
    try {
      const result = input.recoveryCode
        ? await recoverMfa(input.recoveryCode)
        : await verifyMfa({ code: input.code });
      applyVerified(result, {
        fromEnroll: false,
        bilingual: pendingIsInternal,
        loc: internal ? 'en' : locale,
      });
    } catch (err) {
      setMfaError(mfaErrorText(err, pendingIsInternal, locale, method, 'verify'));
    } finally {
      setBusy(false);
    }
  };

  const handleEnrollVerify = async (code: string) => {
    setEnrollError('');
    setBusy(true);
    try {
      const result = await verifyMfaEnrollment(code);
      applyVerified(result, {
        fromEnroll: true,
        bilingual: pendingIsInternal,
        loc: internal ? 'en' : locale,
      });
    } catch (err) {
      if (errorCode(err) === 'mfa_already_enrolled') {
        setEnrollment(null);
        setPendingMfa(previous => ({
          ...(previous ?? { required: true, enrolled: true, verified: false }),
          required: true,
          enrolled: true,
          verified: false,
          state: 'verify_required',
        }));
        setPhase('mfa-challenge');
        setEnrollError('');
        return;
      }
      setEnrollError(mfaErrorText(err, pendingIsInternal, locale, 'totp', 'enroll'));
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryContinue = () => {
    setRecoveryCodes([]);
    if (user && needsPasswordReminder(user)) setPhase('password-reminder');
    else setPhase('workspace');
  };

  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPasswordError('');
    if (newPassword !== confirmPassword) {
      setPasswordError(
        internal
          ? 'New passwords do not match. / 两次输入的新密码不一致。'
          : t('New passwords do not match.')
      );
      return;
    }
    if (newPassword.length < minPasswordLength) {
      setPasswordError(minPasswordMessage);
      return;
    }
    setBusy(true);
    try {
      const updated = await changePassword(currentPassword, newPassword);
      setUser(updated);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPhase(needsPasswordReminder(updated) ? 'password-reminder' : 'workspace');
    } catch (err) {
      setPasswordError(passwordErrorText(err, internal, locale));
    } finally {
      setBusy(false);
    }
  };

  const handleSkipPassword = async () => {
    setBusy(true);
    setPasswordError('');
    try {
      const updated = await dismissPasswordReminder();
      setUser(updated);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPhase(needsPasswordReminder(updated) ? 'password-reminder' : 'workspace');
    } catch (err) {
      setPasswordError(passwordErrorText(err, internal, locale));
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    let logoutFailure: unknown = null;
    try {
      await logout();
    } catch (err) {
      logoutFailure = err;
    }
    resetAuthState();
    setUsername('');
    setLoginError('');
    setPhase('login');
    setLocaleError(false);
    setBusy(false);
    if (logoutFailure) setLoginError(loginErrorText(logoutFailure, false, loginLocale));
  };

  /* ----------------------------------------------------------------------- */
  /* Derived password-policy copy (R08-Q02: 12 with verified 2FA, else 15)   */
  /* ----------------------------------------------------------------------- */

  const hasVerifiedMfa = mfa
    ? mfa.state === 'verified' || (mfa.enrolled === true && mfa.verified === true)
    : internalUser;
  const minPasswordLength = hasVerifiedMfa ? 12 : 15;
  const minPasswordMessage = internal
    ? minPasswordLength === 12
      ? 'Password must be at least 12 characters. / 密码至少需要 12 个字符。'
      : 'Password must be at least 15 characters. / 未启用两步验证时，密码至少需要 15 个字符。'
    : customerText(
        locale,
        minPasswordLength === 12
          ? 'Password must be at least 12 characters.'
          : 'Password must be at least 15 characters.'
      );
  const passwordHint = internal
    ? minPasswordLength === 12
      ? authText(true, 'en', 'At least 12 characters with a letter and a number.', '至少12个字符，包含字母及数字。')
      : authText(true, 'en', 'At least 15 characters with a letter and a number.', '至少15个字符，包含字母及数字。')
    : minPasswordLength === 12
      ? t('At least 12 characters with a letter and a number.')
      : securityText(locale, 'At least 15 characters with a letter and a number.');
  const passwordRuleHint = internal
    ? authText(
        true,
        'en',
        'Use at least 3 character types (letters, numbers, symbols) and avoid common words or your username.',
        '请使用至少 3 类字符（字母、数字、符号），并避免常见词或用户名。'
      )
    : securityText(
        locale,
        'Use at least 3 character types (letters, numbers, symbols) and avoid common words or your username.'
      );

  /* ----------------------------------------------------------------------- */
  /* Render                                                                  */
  /* ----------------------------------------------------------------------- */

  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center bg-[#f8f8f6] text-xs text-slate-500">
        {locale === 'en' ? 'Checking session… / 正在检查会话…' : t('Checking session…')}
      </div>
    );
  }

  if (phase === 'workspace' && user) {
    return (
      <CustomerLanguageProvider
        active={user.type !== 'internal'}
        locale={locale}
        choose={chooseLocale}
        busy={localeBusy}
        error={localeError}
      >
        <RealWorkspace user={user} onSignOut={handleLogout} onUserChange={setUser} />
      </CustomerLanguageProvider>
    );
  }

  return (
    <CustomerLanguageProvider
      active={!internal}
      locale={locale}
      choose={chooseLocale}
      busy={localeBusy || busy}
      error={localeError}
    >
      <div className="min-h-screen bg-[#f8f8f6] text-[#151515] flex flex-col">
        <header className="border-b border-slate-200 bg-white px-5 py-4 text-[#151515] sm:px-8">
          <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3">
            <BrandLockup testId="brand-lockup-login" />
            {!internal && <CustomerLanguageSelect />}
            {user && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                disabled={busy}
                className="min-h-[42px] rounded-xl border border-slate-300 px-4 text-xs font-semibold flex items-center gap-2 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <LogOut className="w-4 h-4" />
                {internal ? 'Sign out / 退出登录' : t('Sign out')}
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 w-full max-w-2xl mx-auto px-4 py-8 sm:py-12">
          {phase === 'login' && (
            <section
              data-testid="real-auth-login"
              className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5"
            >
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-[#fff1e8] text-[#ff681e] grid place-items-center">
                  <LockKeyhole className="w-5 h-5" />
                </div>
                <div>
                  <h1 className="text-lg font-bold">{t('Sign in')}</h1>
                  <p className="text-xs text-slate-500">
                    {t('Customer accounts use AK usernames. Internal users use their work email.')}
                  </p>
                </div>
              </div>

              <form onSubmit={handleLogin} className="space-y-4">
                <label className="block text-xs font-semibold text-slate-700">
                  {t('Username or email')}
                  <input
                    value={username}
                    onChange={event => setUsername(event.target.value)}
                    className={`${inputClass} mt-1 font-mono`}
                    autoComplete="username"
                    required
                  />
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  {t('Password')}
                  <input
                    type="password"
                    value={password}
                    onChange={event => setPassword(event.target.value)}
                    className={`${inputClass} mt-1`}
                    autoComplete="current-password"
                    required
                  />
                </label>
                {loginError && (
                  <div
                    role="alert"
                    data-testid="login-error"
                    className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800"
                  >
                    {loginError}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  data-testid="real-auth-login-submit"
                  className="w-full h-12 rounded-xl bg-[#ff681e] text-white text-sm font-bold hover:bg-[#ed5610] disabled:opacity-50"
                >
                  {busy ? t('Signing in…') : t('Sign in')}
                </button>
              </form>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                {locale === 'en'
                  ? 'Internal users: use your internal email. / 内部用户：请使用内部邮箱登录。'
                  : t('Internal users: use your internal email.')}
              </p>
            </section>
          )}

          {phase === 'mfa-challenge' && (
            <MfaChallengeScreen
              bilingual={pendingIsInternal}
              locale={internal ? 'en' : locale}
              busy={busy}
              error={mfaError}
              onSubmit={handleMfaVerify}
              onBack={() => void backToLogin()}
            />
          )}

          {phase === 'mfa-enroll' && (
            <MfaEnrollScreen
              bilingual={pendingIsInternal}
              locale={internal ? 'en' : locale}
              enrollment={enrollment}
              loading={enrollLoading}
              busy={busy}
              error={enrollError}
              onVerify={handleEnrollVerify}
              onBack={() => void backToLogin()}
              onRetryStart={() =>
                void startEnrollment({
                  bilingual: pendingIsInternal,
                  loc: internal ? 'en' : locale,
                })
              }
            />
          )}

          {phase === 'recovery-codes' && (
            <RecoveryCodesScreen
              bilingual={internal}
              locale={internal ? 'en' : locale}
              codes={recoveryCodes}
              onContinue={handleRecoveryContinue}
            />
          )}

          {phase === 'password-reminder' && user && needsPasswordReminder(user) && (
            <section
              data-testid="real-auth-change-password"
              className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5"
            >
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-amber-50 text-amber-700 grid place-items-center">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h1 className="text-lg font-bold">
                    {internal ? 'Password reminder / 密码安全提醒' : t('Password reminder')}
                  </h1>
                  <p className="text-xs text-slate-500">
                    {internal
                      ? '建议修改初始密码。您也可以跳过，稍后在账户设置中修改。'
                      : t('We recommend changing your initial password. You can skip and change it later in Account settings.')}
                  </p>
                </div>
              </div>
              <form onSubmit={handleChangePassword} className="space-y-4">
                <label className="block text-xs font-semibold text-slate-700">
                  {internal ? 'Current password / 当前密码' : t('Current password')}
                  <input
                    type="password"
                    value={currentPassword}
                    onChange={event => setCurrentPassword(event.target.value)}
                    className={`${inputClass} mt-1`}
                    autoComplete="current-password"
                    required
                  />
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  {internal ? 'New password / 新密码' : t('New password')}
                  <input
                    type="password"
                    value={newPassword}
                    onChange={event => setNewPassword(event.target.value)}
                    className={`${inputClass} mt-1`}
                    autoComplete="new-password"
                    required
                    data-testid="password-reminder-new"
                  />
                  <span className="block mt-1 text-[10px] font-normal text-slate-400" data-testid="password-policy-hint">
                    {passwordHint}
                  </span>
                  <span className="block mt-0.5 text-[10px] font-normal text-slate-400">{passwordRuleHint}</span>
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  {internal ? 'Confirm new password / 确认新密码' : t('Confirm new password')}
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={event => setConfirmPassword(event.target.value)}
                    className={`${inputClass} mt-1`}
                    autoComplete="new-password"
                    required
                  />
                </label>
                {passwordError && (
                  <div
                    role="alert"
                    data-testid="password-reminder-error"
                    className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800"
                  >
                    {passwordError}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-12 rounded-xl bg-slate-900 text-white text-sm font-bold hover:bg-slate-800 disabled:opacity-50"
                >
                  {busy ? t('Saving…') : internal ? 'Save password / 保存密码' : t('Save password')}
                </button>
                <button
                  type="button"
                  data-testid="skip-password-reminder"
                  disabled={busy}
                  onClick={() => void handleSkipPassword()}
                  className="w-full h-11 rounded-xl border border-slate-300 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50"
                >
                  {internal ? 'Skip for now / 暂时跳过' : t('Skip for now')}
                </button>
              </form>
            </section>
          )}
        </main>

        <footer className="flex justify-center border-t border-slate-200 bg-white py-6">
          <BrandLockup size="sm" />
        </footer>
      </div>
    </CustomerLanguageProvider>
  );
};
