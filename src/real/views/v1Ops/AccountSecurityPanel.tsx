import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  disableMfa,
  listMySessions,
  regenerateRecoveryCodes,
  revokeMySession,
  startMfaEnrollment,
  verifyMfaEnrollment,
  type AuthSessionDto,
  type AuthUserDto,
  type MfaStateDto,
} from '../../../auth/api';
import { useCustomerLanguage } from '../../../i18n/customerLanguage';
import { customerText, type CustomerLocale } from '../../../i18n/customerMessages';
import { useInternalLanguage } from '../../internalLanguage';
import { errorCode, errorDetails, opsErrorMessage } from '../../components/v1Ops/errors';
import { securityText } from '../../components/v1Ops/customerSecurityMessages';
import { RecoveryCodesScreen } from '../../components/v1Ops/MfaScreens';
import { ConfirmDialog } from '../../components/v1Ops/ConfirmDialog';
import { Modal } from '../../components/v1Ops/Modal';
import { DataTable } from '../../components/v1Ops/DataTable';
import { SectionCard } from '../../components/v1Ops/SectionCard';
import { InlineAlert } from '../../components/v1Ops/states';
import { StatusBadge } from '../../components/v1Ops/StatusBadge';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { useMyMfaState } from './useMyMfa';
import { isMfaActive } from '../../components/v1Ops/passwordPolicy';

type SecondFactorMode = 'totp' | 'recovery';

function formatDateTime(value: string | null | undefined, locale: CustomerLocale | 'en' | 'zh'): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return value;
  }
}

function summarizeUserAgent(userAgent: string | null | undefined): string {
  if (!userAgent) return '—';
  const ua = userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Safari\//.test(ua) && !/Chrome\//.test(ua)
        ? 'Safari'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : '';
  const os = /iPhone|iPad|iOS/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  const summary = [browser, os].filter(Boolean).join(' · ');
  return summary || ua.slice(0, 64);
}

export interface AccountSecurityPanelProps {
  user: AuthUserDto;
  /** Notified when the account user payload changes (e.g. after disabling 2FA). */
  onUserChange?: (user: AuthUserDto) => void;
  /** Called when the current session was revoked so the shell can sign out. */
  onSignOut?: () => void | Promise<void>;
  testId?: string;
}

/**
 * P09 account security: TOTP two-step verification (customer opt-in / internal
 * mandatory), one-time recovery codes, regeneration, disable with password +
 * second factor, and the signed-in account's active sessions with revocation.
 * Internal: bilingual; customer: four languages.
 */
export const AccountSecurityPanel: React.FC<AccountSecurityPanelProps> = ({
  user,
  onUserChange,
  onSignOut,
  testId = 'account-security-panel',
}) => {
  const customer = useCustomerLanguage();
  const { t: ti, language } = useInternalLanguage();
  const bilingual = user.type === 'internal';
  const locale = customer.locale;
  const L = (en: string, zh: string): string => (bilingual ? ti(en, zh) : securityText(locale, en));

  const { mfa, loading: mfaLoading, setMfa } = useMyMfaState();
  const sessionsState = useAsyncData<AuthSessionDto[]>(() => listMySessions(), []);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  // Enable enrollment dialog
  const [enableOpen, setEnableOpen] = useState(false);
  const [enrollment, setEnrollment] = useState<{ secret: string; otpauthUri: string; expiresAt?: string } | null>(null);
  const [enrollLoading, setEnrollLoading] = useState(false);
  const [enrollError, setEnrollError] = useState('');
  const [enrollCode, setEnrollCode] = useState('');
  const [enrollBusy, setEnrollBusy] = useState(false);
  const [copied, setCopied] = useState<'secret' | 'uri' | null>(null);

  // One-time recovery codes shown after enabling / regenerating
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);

  // Password + second-factor confirmation for regenerate / disable
  const [confirmKind, setConfirmKind] = useState<'regenerate' | 'disable' | null>(null);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmMode, setConfirmMode] = useState<SecondFactorMode>('totp');
  const [confirmCode, setConfirmCode] = useState('');
  const [confirmRecovery, setConfirmRecovery] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');

  // Session revocation
  const [revokeTarget, setRevokeTarget] = useState<AuthSessionDto | 'others' | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState('');

  const enabled = mfa ? mfa.enrolled === true || mfa.state === 'verified' : false;

  useEffect(() => {
    if (!enableOpen) return;
    setEnrollment(null);
    setEnrollError('');
    setEnrollCode('');
    setEnrollLoading(true);
    let cancelled = false;
    startMfaEnrollment()
      .then(result => {
        if (cancelled) return;
        setEnrollment({ secret: result.secret, otpauthUri: result.otpauthUri, expiresAt: result.expiresAt });
      })
      .catch(err => {
        if (cancelled) return;
        setEnrollError(
          errorCode(err) === 'mfa_already_enrolled'
            ? L('Two-step verification is already enabled on this account.', '此账户已启用两步验证。')
            : opsErrorMessage(err, ti)
        );
      })
      .finally(() => {
        if (!cancelled) setEnrollLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enableOpen]);

  const openConfirm = (kind: 'regenerate' | 'disable') => {
    setConfirmKind(kind);
    setConfirmPassword('');
    setConfirmMode('totp');
    setConfirmCode('');
    setConfirmRecovery('');
    setConfirmError('');
  };

  const closeConfirm = () => {
    if (confirmBusy) return;
    setConfirmKind(null);
    setConfirmError('');
  };

  const submitConfirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!confirmKind || confirmBusy) return;
    if (!confirmPassword) {
      setConfirmError(L('Your password is incorrect.', '当前密码不正确。'));
      return;
    }
    if (confirmMode === 'totp' && !/^\d{6}$/.test(confirmCode.replace(/\s+/g, ''))) {
      setConfirmError(L('The verification code is invalid.', '验证码无效。'));
      return;
    }
    if (confirmMode === 'recovery' && !confirmRecovery.trim()) {
      setConfirmError(L('That recovery code is invalid or has already been used.', '恢复码无效或已被使用。'));
      return;
    }
    setConfirmError('');
    setConfirmBusy(true);
    try {
      const secondFactor =
        confirmMode === 'recovery'
          ? { recoveryCode: confirmRecovery.trim().toUpperCase() }
          : { code: confirmCode.replace(/\s+/g, '') };
      if (confirmKind === 'regenerate') {
        const result = await regenerateRecoveryCodes({ password: confirmPassword, ...secondFactor });
        setRecoveryCodes(result.recoveryCodes);
        setConfirmKind(null);
        setNotice(L('Recovery codes have been regenerated. Previous codes no longer work.', '恢复码已重新生成，旧恢复码已失效。'));
      } else {
        const result = await disableMfa({ password: confirmPassword, ...secondFactor });
        setMfa(result.mfa);
        onUserChange?.(result.user);
        setConfirmKind(null);
        setNotice(L('Two-step verification has been disabled.', '两步验证已关闭。'));
      }
      setActionError('');
    } catch (err) {
      const code = errorCode(err);
      if (code === 'password_upgrade_required') {
        setConfirmError(
          L(
            'To disable two-step verification, your password must be at least 15 characters. Update your password first.',
            '关闭两步验证前，密码必须至少 15 位，请先修改密码。'
          )
        );
      } else if (code === 'invalid_credentials') {
        setConfirmError(L('Your password is incorrect.', '当前密码不正确。'));
      } else if (code === 'invalid_mfa_code') {
        setConfirmError(
          confirmMode === 'recovery'
            ? L('That recovery code is invalid or has already been used.', '恢复码无效或已被使用。')
            : L('The verification code is invalid.', '验证码无效。')
        );
      } else if (code === 'mandatory_category_locked') {
        setConfirmError(opsErrorMessage(err, ti));
      } else {
        setConfirmError(opsErrorMessage(err, ti));
      }
    } finally {
      setConfirmBusy(false);
    }
  };

  const submitEnable = async (event: React.FormEvent) => {
    event.preventDefault();
    if (enrollBusy || !enrollment) return;
    const digits = enrollCode.replace(/\D/g, '');
    if (digits.length !== 6) {
      setEnrollError(L('Enter the 6-digit verification code.', '请输入 6 位验证码。'));
      return;
    }
    setEnrollError('');
    setEnrollBusy(true);
    try {
      const result = await verifyMfaEnrollment(digits);
      setMfa(result.mfa);
      if (result.user) onUserChange?.(result.user);
      if (result.recoveryCodes?.length) setRecoveryCodes(result.recoveryCodes);
      setEnableOpen(false);
      setNotice(L('Two-step verification is now enabled. Save your recovery codes.', '两步验证已启用，请保存恢复码。'));
      setActionError('');
    } catch (err) {
      setEnrollError(
        errorCode(err) === 'invalid_mfa_code'
          ? L('The verification code is invalid.', '验证码无效。')
          : opsErrorMessage(err, ti)
      );
    } finally {
      setEnrollBusy(false);
    }
  };

  const copyEnrollment = async (kind: 'secret' | 'uri', value: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        setCopied(kind);
        window.setTimeout(() => setCopied(null), 1800);
      }
    } catch {
      /* optional */
    }
  };

  const revokeSessions = async () => {
    if (!revokeTarget || revokeBusy) return;
    setRevokeBusy(true);
    setRevokeError('');
    try {
      if (revokeTarget === 'others') {
        const targets = (sessionsState.data ?? []).filter(session => !session.current);
        for (const session of targets) {
          await revokeMySession(session.id);
        }
        setNotice(L('Session revoked.', '会话已撤销。'));
        setRevokeTarget(null);
        sessionsState.reload();
        return;
      }
      const target = revokeTarget;
      const result = await revokeMySession(target.id);
      setNotice(L('Session revoked.', '会话已撤销。'));
      setRevokeTarget(null);
      if (target.current || result.revokedCurrent) {
        await onSignOut?.();
        return;
      }
      sessionsState.reload();
    } catch (err) {
      setRevokeError(
        errorCode(err) === 'cannot_modify_self'
          ? L('Session could not be revoked. Please retry.', '会话撤销失败，请重试。')
          : opsErrorMessage(err, ti)
      );
    } finally {
      setRevokeBusy(false);
    }
  };

  if (recoveryCodes.length > 0) {
    return (
      <div data-testid={testId}>
        <RecoveryCodesScreen
          bilingual={bilingual}
          locale={locale}
          codes={recoveryCodes}
          onContinue={() => {
            setRecoveryCodes([]);
            sessionsState.reload();
          }}
        />
      </div>
    );
  }

  const sessions = sessionsState.data ?? [];
  const otherSessions = sessions.filter(session => !session.current);
  const dateLocale: CustomerLocale | 'en' | 'zh' = bilingual ? (language === 'zh' ? 'zh' : 'en') : locale;

  return (
    <div data-testid={testId} className="space-y-4">
      {notice && (
        <div aria-live="polite" data-testid="account-security-notice">
          <InlineAlert tone="success" testId="account-security-notice-alert">
            {notice}
          </InlineAlert>
        </div>
      )}
      {actionError && (
        <InlineAlert tone="danger" live="assertive" testId="account-security-error">
          {actionError}
        </InlineAlert>
      )}

      <SectionCard
        title={L('Two-step verification', '两步验证')}
        description={
          enabled
            ? L('Two-step verification is enabled.', '两步验证已启用。')
            : L('We recommend enabling two-step verification to protect your account.', '建议启用两步验证以保护您的账户。')
        }
        testId="two-factor-card"
        actions={
          <StatusBadge
            value={enabled ? 'enrolled' : 'not_required'}
            label={
              enabled
                ? L('2FA enabled', '已启用两步验证')
                : L('2FA not enabled', '未启用两步验证')
            }
            tone={enabled ? 'success' : 'warning'}
            testId="two-factor-status"
          />
        }
      >
        {bilingual ? (
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            {L(
              'Two-step verification cannot be turned off for internal accounts. Contact your administrator if you lose access.',
              '内部账户不能关闭两步验证。如无法访问，请联系管理员。'
            )}
          </p>
        ) : !enabled ? (
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            {L(
              'We recommend enabling two-step verification to protect your account.',
              '建议启用两步验证以保护您的账户。'
            )}
          </p>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {!enabled && !mfaLoading && (
            <button
              type="button"
              onClick={() => {
                setEnableOpen(true);
                setNotice('');
              }}
              data-testid="two-factor-enable"
              className="fo-btn fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {L('Enable two-step verification', '启用两步验证')}
            </button>
          )}
          {enabled && (
            <>
              <button
                type="button"
                onClick={() => {
                  openConfirm('regenerate');
                  setNotice('');
                }}
                data-testid="two-factor-regenerate"
                className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
              >
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                {L('Regenerate recovery codes', '重新生成恢复码')}
              </button>
              {!bilingual && (
                <button
                  type="button"
                  onClick={() => {
                    openConfirm('disable');
                    setNotice('');
                  }}
                  data-testid="two-factor-disable"
                  className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
                >
                  {L('Disable', '关闭')}
                </button>
              )}
            </>
          )}
        </div>
        {enabled && !bilingual && (
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--muted)]">
            {L(
              'To disable two-step verification, your password must be at least 15 characters. Update your password first.',
              '关闭两步验证前，密码必须至少 15 位，请先修改密码。'
            )}
          </p>
        )}
        {enabled && mfa && typeof mfa === 'object' && 'state' in mfa && !isMfaActive(mfa, bilingual) && (
          <p className="mt-2 text-[11px] text-amber-700">
            {L(
              'Two-step verification is not set up yet. Reload the page to start again.',
              '尚未完成两步验证绑定，请刷新页面重新开始。'
            )}
          </p>
        )}
      </SectionCard>

      <SectionCard
        title={L('Active sessions', '活动会话')}
        description={L(
          'Sessions listed here are signed in to your account. Revoking a session signs that device out immediately.',
          '以下为已登录您账户的会话。撤销后该设备会立即退出登录。'
        )}
        testId="sessions-card"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {otherSessions.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setRevokeError('');
                  setRevokeTarget('others');
                }}
                data-testid="session-revoke-others"
                className="fo-btn min-h-[40px]"
              >
                {L('Revoke other sessions', '撤销其他会话')}
              </button>
            )}
            <button
              type="button"
              onClick={sessionsState.reload}
              data-testid="sessions-refresh"
              disabled={sessionsState.loading}
              className="fo-btn inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${sessionsState.loading ? 'animate-spin motion-reduce:animate-none' : ''}`}
                aria-hidden="true"
              />
              {L('Refresh', '刷新')}
            </button>
          </div>
        }
      >
        {revokeError && (
          <InlineAlert tone="danger" live="assertive" testId="session-revoke-error" className="mb-3">
            {revokeError}
          </InlineAlert>
        )}
        {sessionsState.error ? (
          <InlineAlert
            tone="danger"
            testId="sessions-error"
            action={
              <button type="button" onClick={sessionsState.reload} className="fo-btn min-h-[36px]">
                {L('Refresh', '刷新')}
              </button>
            }
          >
            {L('Sessions could not be loaded.', '无法加载会话列表。')}
          </InlineAlert>
        ) : sessionsState.loading && sessions.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--muted)]">
            {L('Loading…', '加载中…')}
          </div>
        ) : (
          <DataTable<AuthSessionDto>
            testId="sessions-list"
            caption={L('Active sessions', '活动会话')}
            columns={[
              {
                key: 'device',
                header: L('Device', '设备'),
                render: session => (
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                      {session.current ? (
                        <Smartphone className="h-3.5 w-3.5 text-[var(--orange-deep)]" aria-hidden="true" />
                      ) : (
                        <MonitorSmartphone className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                      )}
                      <span>{summarizeUserAgent(session.userAgent)}</span>
                      {session.current && (
                        <StatusBadge
                          value="active"
                          label={L('This device', '当前设备')}
                          tone="success"
                          testId="session-current-badge"
                        />
                      )}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--muted)]">{session.id.slice(0, 8)}</div>
                  </div>
                ),
              },
              {
                key: 'signedIn',
                header: L('Signed in', '登录时间'),
                render: session => (
                  <span className="text-[11px]">{formatDateTime(session.createdAt, dateLocale)}</span>
                ),
              },
              {
                key: 'lastActive',
                header: L('Last active', '最近活动'),
                render: session => (
                  <span className="text-[11px]">{formatDateTime(session.lastSeenAt, dateLocale)}</span>
                ),
              },
              {
                key: 'expires',
                header: L('Expires', '到期'),
                render: session => (
                  <span className="text-[11px]">
                    {formatDateTime(session.absoluteExpiresAt ?? session.idleExpiresAt, dateLocale)}
                  </span>
                ),
                hideOnMobile: true,
              },
              {
                key: 'actions',
                header: '',
                align: 'right',
                render: session => (
                  <button
                    type="button"
                    onClick={() => {
                      setRevokeError('');
                      setRevokeTarget(session);
                    }}
                    data-testid={session.current ? 'session-revoke-current' : `session-revoke-${session.id}`}
                    className="fo-btn min-h-[36px] !px-2.5 !text-[11px]"
                  >
                    {L('Revoke', '撤销')}
                  </button>
                ),
              },
            ]}
            rows={sessions}
            rowKey={session => session.id}
            rowTestId={session => (session.current ? 'session-row-current' : `session-row-${session.id}`)}
            empty={
              <div data-testid="sessions-empty" className="py-4 text-center text-xs text-[var(--muted)]">
                {L('No other active sessions.', '没有其他活动会话。')}
              </div>
            }
          />
        )}
      </SectionCard>

      {/* Enable enrollment dialog */}
      <Modal
        open={enableOpen}
        onClose={() => {
          if (!enrollBusy) setEnableOpen(false);
        }}
        title={L('Enable two-step verification', '启用两步验证')}
        description={L(
          'Open your authenticator app, then enter this key manually or copy the setup link. This key is shown only once; do not share it.',
          '请打开身份验证器应用，手动输入此密钥或复制设置链接。密钥仅显示一次，请勿分享。'
        )}
        size="md"
        busy={enrollBusy}
        closeOnEscape={!enrollBusy}
        testId="mfa-enable-dialog"
        footer={
          <>
            <button
              type="button"
              onClick={() => setEnableOpen(false)}
              disabled={enrollBusy}
              className="fo-btn min-h-[42px] disabled:opacity-50"
            >
              {L('Cancel', '取消')}
            </button>
            <button
              type="submit"
              form="mfa-enable-form"
              disabled={enrollBusy || enrollLoading || !enrollment}
              data-testid="mfa-enable-submit"
              className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50"
            >
              {enrollBusy ? L('Finishing setup…', '正在完成设置…') : L('Enable two-step verification', '启用两步验证')}
            </button>
          </>
        }
      >
        {enrollLoading ? (
          <div className="py-8 text-center text-xs text-[var(--muted)]">
            {L('Preparing setup…', '正在准备绑定…')}
          </div>
        ) : !enrollment ? (
          <div className="space-y-3">
            {enrollError && (
              <InlineAlert tone="danger" live="assertive" testId="mfa-enable-error">
                {enrollError}
              </InlineAlert>
            )}
            <button
              type="button"
              onClick={() => {
                setEnableOpen(false);
                window.setTimeout(() => setEnableOpen(true), 0);
              }}
              className="fo-btn min-h-[42px]"
            >
              {L('Try again', '重试')}
            </button>
          </div>
        ) : (
          <form id="mfa-enable-form" onSubmit={submitEnable} className="space-y-4" noValidate>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
              <div className="text-[11px] font-semibold text-[var(--muted)]">{L('Setup key', '设置密钥')}</div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <code
                  data-testid="mfa-enable-secret"
                  className="min-w-0 flex-1 break-all rounded-lg bg-white px-2.5 py-2 font-mono text-sm font-semibold tracking-wider"
                >
                  {enrollment.secret}
                </code>
                <button
                  type="button"
                  onClick={() => void copyEnrollment('secret', enrollment.secret)}
                  className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
                  data-testid="mfa-enable-copy-secret"
                >
                  {copied === 'secret' ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  {copied === 'secret' ? L('Copied.', '已复制。') : L('Copy key', '复制密钥')}
                </button>
              </div>
              <details className="mt-2 text-[11px] text-[var(--muted)]">
                <summary className="cursor-pointer font-semibold">{L('Setup link', '设置链接')}</summary>
                <code
                  data-testid="mfa-enable-otpauth-uri"
                  className="mt-2 block break-all rounded-lg bg-white px-2.5 py-2 font-mono text-[10px]"
                >
                  {enrollment.otpauthUri}
                </code>
                <button
                  type="button"
                  onClick={() => void copyEnrollment('uri', enrollment.otpauthUri)}
                  className="fo-btn mt-2 inline-flex min-h-[36px] items-center gap-1.5"
                >
                  {copied === 'uri' ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  {copied === 'uri' ? L('Copied.', '已复制。') : L('Copy link', '复制链接')}
                </button>
              </details>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="mfa-enable-code" className="block text-xs font-semibold">
                {L('Verification code', '验证码')}
              </label>
              <input
                id="mfa-enable-code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                maxLength={6}
                value={enrollCode}
                onChange={event => setEnrollCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                data-testid="mfa-enable-code"
                placeholder="000000"
                className="fo-input font-mono tracking-[0.35em]"
              />
              <div className="text-[11px] text-[var(--muted)]">
                {L('Enter the 6-digit code from your app to finish setup.', '请输入应用中的 6 位验证码以完成设置。')}
              </div>
            </div>
            {enrollError && (
              <InlineAlert tone="danger" live="assertive" testId="mfa-enable-error">
                {enrollError}
              </InlineAlert>
            )}
          </form>
        )}
      </Modal>

      {/* Password + second-factor confirmation for regenerate / disable */}
      <Modal
        open={confirmKind !== null}
        onClose={closeConfirm}
        title={
          confirmKind === 'disable'
            ? L('Disable two-step verification', '关闭两步验证')
            : L('Regenerate recovery codes', '重新生成恢复码')
        }
        description={
          confirmKind === 'disable'
            ? L(
                'Confirm with your current password and verification code. To disable two-step verification, your password must be at least 15 characters.',
                '请使用当前密码和验证码确认。关闭两步验证前，密码必须至少 15 位。'
              )
            : L(
                'Confirm with your current password and verification code. Previous recovery codes will stop working immediately.',
                '请使用当前密码和验证码确认。旧恢复码将立即失效。'
              )
        }
        size="sm"
        busy={confirmBusy}
        testId="mfa-confirm-dialog"
        footer={
          <>
            <button
              type="button"
              onClick={closeConfirm}
              disabled={confirmBusy}
              className="fo-btn min-h-[42px] disabled:opacity-50"
            >
              {L('Cancel', '取消')}
            </button>
            <button
              type="submit"
              form="mfa-confirm-form"
              disabled={confirmBusy}
              data-testid="mfa-confirm-submit"
              className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-50"
            >
              {confirmBusy
                ? L('Saving…', '保存中…')
                : confirmKind === 'disable'
                  ? L('Disable two-step verification', '关闭两步验证')
                  : L('Regenerate recovery codes', '重新生成恢复码')}
            </button>
          </>
        }
      >
        <form id="mfa-confirm-form" onSubmit={submitConfirm} className="space-y-3.5" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="mfa-confirm-password" className="block text-xs font-semibold">
              {L('Current password', '当前密码')}
            </label>
            <input
              id="mfa-confirm-password"
              type="password"
              autoComplete="current-password"
              value={confirmPassword}
              onChange={event => setConfirmPassword(event.target.value)}
              data-testid="mfa-confirm-password"
              className="fo-input"
            />
          </div>
          <div className="flex gap-1.5" role="group" aria-label={L('Second factor method', '第二因素方式')}>
            <button
              type="button"
              onClick={() => {
                setConfirmMode('totp');
                setConfirmError('');
              }}
              aria-pressed={confirmMode === 'totp'}
              className={`min-h-[36px] rounded-lg px-3 text-[11px] font-bold ${
                confirmMode === 'totp'
                  ? 'bg-[var(--nav-active-bg)] text-white'
                  : 'border border-[var(--line)] bg-white text-[var(--muted)]'
              }`}
            >
              {L('Authenticator code', '身份验证器验证码')}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmMode('recovery');
                setConfirmError('');
              }}
              aria-pressed={confirmMode === 'recovery'}
              className={`min-h-[36px] rounded-lg px-3 text-[11px] font-bold ${
                confirmMode === 'recovery'
                  ? 'bg-[var(--nav-active-bg)] text-white'
                  : 'border border-[var(--line)] bg-white text-[var(--muted)]'
              }`}
            >
              {L('Use recovery code', '使用恢复码')}
            </button>
          </div>
          {confirmMode === 'totp' ? (
            <div className="space-y-1.5">
              <label htmlFor="mfa-confirm-code" className="block text-xs font-semibold">
                {L('Verification code', '验证码')}
              </label>
              <input
                id="mfa-confirm-code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                maxLength={6}
                value={confirmCode}
                onChange={event => setConfirmCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                data-testid="mfa-confirm-code"
                placeholder="000000"
                className="fo-input font-mono tracking-[0.35em]"
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="mfa-confirm-recovery" className="block text-xs font-semibold">
                {L('Recovery code', '恢复码')}
              </label>
              <input
                id="mfa-confirm-recovery"
                type="text"
                autoComplete="off"
                value={confirmRecovery}
                onChange={event => setConfirmRecovery(event.target.value)}
                data-testid="mfa-confirm-recovery"
                placeholder="XXXX-XXXX-XXXX-XXXX"
                className="fo-input font-mono uppercase tracking-wider"
              />
            </div>
          )}
          {confirmError && (
            <InlineAlert tone="danger" live="assertive" testId="mfa-confirm-error">
              {confirmError}
            </InlineAlert>
          )}
        </form>
      </Modal>

      {/* Session revocation confirmation */}
      <ConfirmDialog
        open={revokeTarget !== null}
        title={
          revokeTarget === 'others'
            ? L('Revoke other sessions', '撤销其他会话')
            : revokeTarget?.current
              ? L('Revoke this session? You will be signed out on this device.', '撤销此会话？该设备将被登出。')
              : L('Revoke session', '撤销会话')
        }
        description={
          revokeTarget === 'others'
            ? L(
                'All other devices signed in to your account will be signed out immediately. This device stays signed in.',
                '其他已登录您账户的设备将立即退出登录，当前设备保持登录。'
              )
            : L(
                'The device will be signed out immediately and must sign in again.',
                '该设备将立即退出登录，需要重新登录。'
              )
        }
        confirmLabel={L('Revoke', '撤销')}
        cancelLabel={L('Cancel', '取消')}
        tone="danger"
        busy={revokeBusy}
        error={revokeError}
        onConfirm={() => void revokeSessions()}
        onCancel={() => {
          if (!revokeBusy) {
            setRevokeTarget(null);
            setRevokeError('');
          }
        }}
        testId="session-revoke-confirm"
      />
    </div>
  );
};

/** Customer-facing wrapper text used by AccountSettings (kept for reuse/tests). */
export function customerPasswordHint(locale: CustomerLocale, hasVerifiedMfa: boolean): string {
  return hasVerifiedMfa
    ? customerText(locale, 'At least 12 characters with a letter and a number.')
    : securityText(locale, 'At least 15 characters with a letter and a number.');
}
