import React from 'react';
import { AlertTriangle, Inbox, LoaderCircle, RefreshCw, ShieldAlert } from 'lucide-react';

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

export const LoadingState: React.FC<{
  label: string;
  variant?: 'page' | 'section' | 'table' | 'cards';
  rows?: number;
  testId?: string;
}> = ({ label, variant = 'section', rows = 3, testId }) => {
  if (variant === 'table' || variant === 'cards') {
    return (
      <div data-testid={testId} role="status" aria-live="polite" className="space-y-2">
        <span className="sr-only">{label}</span>
        {Array.from({ length: rows }).map((_, index) => (
          <div
            key={index}
            aria-hidden="true"
            className="h-9 animate-pulse rounded-xl bg-slate-100"
          />
        ))}
      </div>
    );
  }
  return (
    <div
      data-testid={testId}
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--muted)]"
    >
      <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
      {label}
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Empty / no-result                                                   */
/* ------------------------------------------------------------------ */

export interface EmptyStateProps {
  title: string;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  action?: { label: string; onClick: () => void; variant?: 'primary' | 'secondary' };
  secondaryAction?: { label: string; onClick: () => void };
  tone?: 'neutral' | 'error';
  compact?: boolean;
  testId?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  title,
  description,
  icon,
  action,
  secondaryAction,
  tone = 'neutral',
  compact = false,
  testId,
}) => (
  <div
    data-testid={testId}
    className={`flex flex-col items-center justify-center rounded-xl border border-dashed px-4 text-center ${
      compact ? 'py-5' : 'py-9'
    } ${tone === 'error' ? 'border-rose-200 bg-rose-50/50' : 'border-slate-200 bg-slate-50/60'}`}
  >
    <div
      aria-hidden="true"
      className={`mb-2 grid h-9 w-9 place-items-center rounded-full ${
        tone === 'error' ? 'bg-rose-100 text-rose-700' : 'bg-white text-slate-500'
      }`}
    >
      {icon ?? <Inbox className="h-4 w-4" />}
    </div>
    <div className="text-xs font-bold text-[var(--ink)]">{title}</div>
    {description && (
      <div className="mt-1 max-w-md text-[11px] leading-relaxed text-[var(--muted)]">{description}</div>
    )}
    {(action || secondaryAction) && (
      <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            className={`min-h-[38px] rounded-[10px] px-3.5 text-xs font-bold ${
              action.variant === 'secondary'
                ? 'border border-slate-300 bg-white text-[var(--ink)]'
                : 'fo-btn-primary'
            }`}
          >
            {action.label}
          </button>
        )}
        {secondaryAction && (
          <button
            type="button"
            onClick={secondaryAction.onClick}
            className="min-h-[38px] rounded-[10px] border border-slate-300 bg-white px-3.5 text-xs font-semibold"
          >
            {secondaryAction.label}
          </button>
        )}
      </div>
    )}
  </div>
);

/* ------------------------------------------------------------------ */
/* Error                                                               */
/* ------------------------------------------------------------------ */

export interface ErrorStateProps {
  title?: string;
  message: string;
  code?: string;
  technicalDetail?: string;
  onRetry?: () => void;
  retryLabel?: string;
  actions?: React.ReactNode;
  compact?: boolean;
  testId?: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  title,
  message,
  code,
  technicalDetail,
  onRetry,
  retryLabel,
  actions,
  compact = false,
  testId,
}) => (
  <div
    role="alert"
    data-testid={testId}
    className={`flex flex-wrap items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-900 ${
      compact ? 'p-2.5 text-[11px]' : 'p-4 text-xs'
    }`}
  >
    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
    <div className="min-w-0 flex-1">
      {title && <div className="font-bold">{title}</div>}
      <div className="leading-relaxed">{message}</div>
      {code && (
        <div className="mt-1 font-mono text-[10px] text-rose-700/80">
          {code}
          {technicalDetail && technicalDetail !== message ? ` · ${technicalDetail}` : ''}
        </div>
      )}
      {!code && technicalDetail && technicalDetail !== message && (
        <div className="mt-1 break-words text-[10px] text-rose-700/80">{technicalDetail}</div>
      )}
    </div>
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {actions}
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 text-[11px] font-bold text-rose-900 hover:bg-rose-50"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {retryLabel ?? 'Retry'}
        </button>
      )}
    </div>
  </div>
);

/* ------------------------------------------------------------------ */
/* Inline alert                                                        */
/* ------------------------------------------------------------------ */

const ALERT_TONE: Record<'info' | 'success' | 'warning' | 'danger', string> = {
  info: 'border-sky-200 bg-sky-50 text-sky-900',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  warning: 'border-amber-200 bg-amber-50 text-amber-900',
  danger: 'border-rose-200 bg-rose-50 text-rose-900',
};

export interface InlineAlertProps {
  tone: 'info' | 'success' | 'warning' | 'danger';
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
  dismissLabel = 'Dismiss',
  live = 'polite',
  testId,
  className = '',
}) => (
  <div
    role={tone === 'danger' ? 'alert' : 'status'}
    aria-live={live === 'off' ? undefined : live}
    data-testid={testId}
    className={`flex flex-wrap items-start gap-2 rounded-xl border px-3 py-2.5 text-[11px] leading-relaxed ${ALERT_TONE[tone]} ${className}`}
  >
    <div className="min-w-0 flex-1">
      {title && <div className="font-bold">{title}</div>}
      {children && <div className={title ? 'mt-0.5' : ''}>{children}</div>}
    </div>
    {action}
    {dismissible && (
      <button
        type="button"
        onClick={onDismiss}
        aria-label={dismissLabel}
        className="rounded-md px-1.5 py-0.5 text-[11px] font-bold underline-offset-2 hover:underline"
      >
        ×
      </button>
    )}
  </div>
);

/* ------------------------------------------------------------------ */
/* Permission notice                                                   */
/* ------------------------------------------------------------------ */

export const PermissionNotice: React.FC<{
  required: string;
  message: string;
  title?: string;
  testId?: string;
}> = ({ required, message, title, testId }) => (
  <div
    data-testid={testId ?? 'permission-notice'}
    role="status"
    className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700"
  >
    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
    <div className="min-w-0 flex-1">
      {title && <div className="font-bold text-[var(--ink)]">{title}</div>}
      <div className="leading-relaxed">{message}</div>
      <code className="mt-1 inline-block rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
        {required}
      </code>
    </div>
  </div>
);
