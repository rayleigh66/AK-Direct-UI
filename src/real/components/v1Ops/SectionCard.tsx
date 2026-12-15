import React from 'react';

export interface SectionCardProps {
  title?: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  tone?: 'default' | 'warning' | 'danger';
  id?: string;
  className?: string;
  testId?: string;
  /** Heading level for the section title; defaults to h2. */
  headingLevel?: 2 | 3;
}

const TONE_CLASS: Record<NonNullable<SectionCardProps['tone']>, string> = {
  default: '',
  warning: 'border-amber-200',
  danger: 'border-rose-200',
};

/** Shared V1 content card with optional heading and actions. */
export const SectionCard: React.FC<SectionCardProps> = ({
  title,
  description,
  actions,
  children,
  tone = 'default',
  id,
  className = '',
  testId,
  headingLevel = 2,
}) => {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <section
      id={id}
      data-testid={testId}
      className={`fo-card p-4 sm:p-5 ${TONE_CLASS[tone]} ${className}`}
    >
      {(title || actions || description) && (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            {title && <Heading className="text-sm font-bold text-[var(--ink)]">{title}</Heading>}
            {description && (
              <div className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">{description}</div>
            )}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
};
