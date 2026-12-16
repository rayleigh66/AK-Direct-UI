import React from 'react';

export interface KpiCardProps {
  label: string;
  /** Formatted value; `null` renders N/A (never an invented 0). */
  value: string | number | null;
  unit?: string;
  /** Short definition / caveat shown under the value. */
  hint?: React.ReactNode;
  /** Longer definition surfaced via a title tooltip / accessible description. */
  definition?: string;
  icon?: React.ReactNode;
  loading?: boolean;
  tone?: 'default' | 'success' | 'warning' | 'danger' | 'info' | 'orange';
  testId?: string;
  valueTestId?: string;
  className?: string;
}

const TONE_CLASS: Record<NonNullable<KpiCardProps['tone']>, string> = {
  default: '',
  success: 'border-emerald-200 bg-emerald-50/60',
  warning: 'border-amber-200 bg-amber-50/60',
  danger: 'border-rose-200 bg-rose-50/60',
  info: 'border-sky-200 bg-sky-50/60',
  orange: 'border-orange-200 bg-orange-50/60',
};

/**
 * Shared V1 KPI card (UI_UX_V1 §4.3.2): label, formatted value, unit, hint and
 * explicit N/A for missing data. `loading` renders a placeholder without
 * showing a stale or fabricated number.
 */
export const KpiCard: React.FC<KpiCardProps> = ({
  label,
  value,
  unit,
  hint,
  definition,
  icon,
  loading = false,
  tone = 'default',
  testId,
  valueTestId,
  className = '',
}) => {
  const isNa = value === null;
  const display = loading ? '…' : isNa ? 'N/A' : value;
  return (
    <div
      data-testid={testId}
      className={`fo-card flex min-w-0 flex-col gap-1 p-3 sm:p-3.5 ${TONE_CLASS[tone]} ${className}`}
      title={definition}
    >
      <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-snug text-[var(--muted)]">
        {icon && (
          <span className="shrink-0 text-[var(--orange-deep)]" aria-hidden="true">
            {icon}
          </span>
        )}
        <span className="min-w-0 break-words">{label}</span>
      </div>
      <div className="flex min-w-0 flex-wrap items-baseline gap-1">
        <span
          data-testid={valueTestId}
          className={`tabular-nums text-xl font-extrabold leading-tight sm:text-2xl ${
            isNa ? 'text-[var(--muted)]' : 'text-[var(--ink)]'
          }`}
        >
          {display}
        </span>
        {unit && !isNa && !loading && <span className="text-[11px] font-semibold text-[var(--muted)]">{unit}</span>}
      </div>
      {hint && <div className="text-[10px] leading-snug text-[var(--muted)]">{hint}</div>}
      {definition && (
        <span className="sr-only">{definition}</span>
      )}
    </div>
  );
};
