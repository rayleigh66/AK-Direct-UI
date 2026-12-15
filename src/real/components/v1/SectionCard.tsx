import React from 'react';

export interface SectionCardProps {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  tone?: 'default' | 'warning' | 'danger';
  id?: string;
  className?: string;
  testId?: string;
  as?: 'section' | 'div' | 'article';
}

const TONE: Record<NonNullable<SectionCardProps['tone']>, string> = {
  default: 'border-[var(--card-border)] bg-white',
  warning: 'border-amber-200 bg-[#fffbeb]',
  danger: 'border-rose-200 bg-rose-50',
};

/** White card with optional heading row. Used for all V1 admin sections. */
export const SectionCard: React.FC<SectionCardProps> = ({
  title,
  description,
  actions,
  children,
  tone = 'default',
  id,
  className = '',
  testId,
  as: Tag = 'section',
}) => (
  <Tag
    id={id}
    data-testid={testId}
    className={`min-w-0 rounded-2xl border p-4 shadow-[var(--shadow)] sm:p-5 ${TONE[tone]} ${className}`}
  >
    {(title || actions) && (
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          {title && <h2 className="text-sm font-extrabold text-[var(--ink)]">{title}</h2>}
          {description && (
            <div className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">{description}</div>
          )}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    )}
    {children}
  </Tag>
);
