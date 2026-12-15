import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  RefreshCw,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';

/* -------------------------------------------------------------------------- */
/* EmptyState                                                                 */
/* -------------------------------------------------------------------------- */

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  action?: { label: string; onClick: () => void; variant?: 'primary' | 'secondary'; testId?: string };
  secondaryAction?: { label: string; onClick: () => void; testId?: string };
  tone?: 'neutral' | 'error';
  testId?: string;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  secondaryAction,
  tone = 'neutral',
  testId,
  className = '',
}) => (
  <div
    data-testid={testId}
    className={`flex flex-col items-center justify-center rounded-2xl border border-dashed px-5 py-9 text-center ${
      tone === 'error' ? 'border-rose-200 bg-rose-50/60' : 'border-[var(--line)] bg-[var(--subtle-bg)]/60'
    } ${className}`}
  >
    {icon && (
      <div
        className={`mb-3 grid h-11 w-11 place-items-center rounded-xl ${
          tone === 'error' ? 'bg-rose-100 text-rose-700' : 'bg-white text-[var(--muted)]'
        }`}
        aria-hidden="true"
      >
        {icon}
      </div>
    )}
    <h3 className="text-sm font-bold text-[var(--ink)]">{title}</h3>
    {description && (
      <div className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--muted)]">{description}</div>
    )}
    {(action || secondaryAction) && (
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            data-testid={action.testId}
            className={`fo-btn min-h-[42px] ${action.variant === 'secondary' ? '' : 'fo-btn-primary'}`}
          >
            {action.label}
          </button>
        )}
        {secondaryAction && (
          <button
            type="button"
            onClick={secondaryAction.onClick}
            data-testid={secondaryAction.testId}
            className="fo-btn min-h-[42px]"
          >
            {secondaryAction.label}
          </button>
        )}
      </div>
    )}
  </div>
);

/* -------------------------------------------------------------------------- */
/* ErrorState                                                                 */
/* -------------------------------------------------------------------------- */

export interface ErrorStateProps {
  title?: string;
  message: string;
  code?: string;
  technicalDetail?: string;
  onRetry?: () => void;
  retryLabel?: string;
  actions?: React.ReactNode;
  testId?: string;
  className?: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  title,
  message,
  code,
  technicalDetail,
  onRetry,
  retryLabel,
  actions,
  testId,
  className = '',
}) => {
  const { t } = useInternalLanguage();
  return (
    <div
      role="alert"
      data-testid={testId}
      className={`rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900 sm:p-5 ${className}`}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold">{title ?? t('Unable to load', '加载失败')}</div>
          <div className="mt-1 leading-relaxed">{message}</div>
          {code && <div className="mt-1 font-mono text-[10px] text-rose-700">{code}</div>}
          {technicalDetail && (
            <details className="mt-2 text-[10px]">
              <summary className="cursor-pointer font-semibold">{t('Technical detail', '技术详情')}</summary>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-white/70 p-2 font-mono">
                {technicalDetail}
              </pre>
            </details>
          )}
          {(onRetry || actions) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  data-testid={testId ? `${testId}-retry` : undefined}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-rose-700 px-3 text-xs font-semibold text-white hover:bg-rose-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  {retryLabel ?? t('Retry', '重试')}
                </button>
              )}
              {actions}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* InlineAlert                                                                */
/* -------------------------------------------------------------------------- */

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

const ALERT_CLASS: Record<AlertTone, string> = {
  info: 'border-sky-200 bg-sky-50 text-sky-900',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  warning: 'border-amber-200 bg-amber-50 text-amber-900',
  danger: 'border-rose-200 bg-rose-50 text-rose-900',
};

const ALERT_ICON: Record<AlertTone, React.ReactNode> = {
  info: <Info className="h-4 w-4" aria-hidden="true" />,
  success: <CheckCircle2 className="h-4 w-4" aria-hidden="true" />,
  warning: <AlertTriangle className="h-4 w-4" aria-hidden="true" />,
  danger: <XCircle className="h-4 w-4" aria-hidden="true" />,
};

export interface InlineAlertProps {
  tone: AlertTone;
  title?: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  dismissible?: boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
  live?: 'polite' | 'assertive' | 'off';
  testId?: string;
  className?: string;
}

export const InlineAlert: React.FC<InlineAlertProps> = ({
  tone,
  title,
  children,
  action,
  dismissible = false,
  onDismiss,
  dismissLabel,
  live,
  testId,
  className = '',
}) => {
  const { t } = useInternalLanguage();
  const role = live === 'assertive' ? 'alert' : live === 'polite' ? 'status' : undefined;
  return (
    <div
      role={role}
      data-testid={testId}
      className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs leading-relaxed ${ALERT_CLASS[tone]} ${className}`}
    >
      <span className="mt-0.5 shrink-0">{ALERT_ICON[tone]}</span>
      <div className="min-w-0 flex-1">
        {title && <div className="font-bold">{title}</div>}
        {children && <div className={title ? 'mt-0.5' : ''}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
      {dismissible && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel ?? t('Dismiss', '关闭提示')}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg hover:bg-black/5"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* LoadingState                                                               */
/* -------------------------------------------------------------------------- */

export interface LoadingStateProps {
  variant?: 'page' | 'section' | 'table' | 'cards';
  label: string;
  rows?: number;
  testId?: string;
  className?: string;
}

export const LoadingState: React.FC<LoadingStateProps> = ({
  variant = 'section',
  label,
  rows = 3,
  testId,
  className = '',
}) => (
  <div
    role="status"
    aria-live="polite"
    data-testid={testId}
    className={`flex flex-col items-center justify-center gap-2 text-xs text-[var(--muted)] ${
      variant === 'page' ? 'min-h-[40vh]' : 'py-8'
    } ${className}`}
  >
    <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
    <span>{label}</span>
    {variant === 'cards' && rows > 0 && (
      <div className="mt-2 grid w-full grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-hidden="true">
        {Array.from({ length: rows }).map((_, index) => (
          <div key={index} className="h-16 animate-pulse rounded-xl bg-[var(--subtle-bg)]" />
        ))}
      </div>
    )}
  </div>
);

/* -------------------------------------------------------------------------- */
/* PermissionNotice                                                           */
/* -------------------------------------------------------------------------- */

export interface PermissionNoticeProps {
  /** Required permission key(s), shown as context for internal users. */
  required: string;
  message?: string;
  back?: { label: string; onClick: () => void };
  testId?: string;
}

export const PermissionNotice: React.FC<PermissionNoticeProps> = ({
  required,
  message,
  back,
  testId,
}) => {
  const { t } = useInternalLanguage();
  return (
    <div
      data-testid={testId}
      className="fo-card mx-auto max-w-xl p-6 text-center"
    >
      <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-xl bg-amber-50 text-amber-700">
        <ShieldAlert className="h-6 w-6" aria-hidden="true" />
      </div>
      <h2 className="text-base font-bold">{t('You do not have access to this page', '你没有访问此页面的权限')}</h2>
      <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
        {message ??
          t(
            'Your account does not have the permission required for this page. Ask a highest administrator to grant it if you need access.',
            '当前账户缺少此页面所需的权限。如确需访问，请联系最高管理员授予。'
          )}
      </p>
      <p className="mt-3 inline-block rounded-lg bg-[var(--subtle-bg)] px-2.5 py-1 font-mono text-[10px] text-[var(--muted)]">
        {required}
      </p>
      {back && (
        <div className="mt-4">
          <button type="button" onClick={back.onClick} className="fo-btn min-h-[42px]">
            {back.label}
          </button>
        </div>
      )}
    </div>
  );
};
