import React from 'react';
import { ArrowLeft } from 'lucide-react';

export interface PageHeaderProps {
  title: string;
  description?: React.ReactNode;
  eyebrow?: string;
  back?: { label: string; onClick: () => void };
  actions?: React.ReactNode;
  meta?: React.ReactNode;
  testId?: string;
}

/** Consistent page heading: h1 + description + primary actions + meta. */
export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  description,
  eyebrow,
  back,
  actions,
  meta,
  testId,
}) => (
  <header
    data-testid={testId ?? 'v1-page-header'}
    className="flex flex-wrap items-start justify-between gap-3"
  >
    <div className="min-w-0 flex-1">
      {back && (
        <button
          type="button"
          onClick={back.onClick}
          className="mb-2 inline-flex min-h-[36px] items-center gap-1.5 text-[11px] font-bold text-[var(--muted)] hover:text-[var(--ink)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          {back.label}
        </button>
      )}
      {eyebrow && <div className="fo-eyebrow">{eyebrow}</div>}
      <h1 className="fo-page-title mt-0.5 break-words">{title}</h1>
      {description && (
        <p className="mt-1.5 max-w-3xl text-xs leading-relaxed text-[var(--muted)]">
          {description}
        </p>
      )}
      {meta && <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">{meta}</div>}
    </div>
    {actions && (
      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">{actions}</div>
    )}
  </header>
);
