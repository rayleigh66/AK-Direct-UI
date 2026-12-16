import React from 'react';
import { ArrowLeft } from 'lucide-react';

export interface PageHeaderProps {
  /** Page title rendered as the single h1. */
  title: string;
  description?: React.ReactNode;
  /** Optional context label above the title. */
  eyebrow?: string;
  back?: { label: string; onClick: () => void };
  /** Primary actions, right-aligned; wraps below the title on narrow screens. */
  actions?: React.ReactNode;
  /** Scope, data-as-of or definition notes. */
  meta?: React.ReactNode;
  sticky?: boolean;
  testId?: string;
}

/** Shared V1 page header (internal ops): one h1, responsive actions, optional back. */
export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  description,
  eyebrow,
  back,
  actions,
  meta,
  sticky = false,
  testId,
}) => (
  <header
    data-testid={testId}
    className={`${sticky ? 'sticky top-[74px] z-20 -mx-3 border-b border-[var(--line)] bg-[var(--bg)]/95 px-3 py-3 backdrop-blur sm:-mx-6 sm:px-6' : ''} mb-4`}
  >
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="min-w-0 flex-1">
        {back && (
          <button
            type="button"
            onClick={back.onClick}
            className="mb-2 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg text-xs font-semibold text-[var(--muted)] hover:text-[var(--ink)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {back.label}
          </button>
        )}
        {eyebrow && <div className="fo-eyebrow mb-1">{eyebrow}</div>}
        <h1 className="fo-page-title break-words">{title}</h1>
        {description && (
          <p className="mt-1.5 max-w-3xl text-xs leading-relaxed text-[var(--muted)]">{description}</p>
        )}
        {meta && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--muted)]">{meta}</div>}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2" data-testid={testId ? `${testId}-actions` : undefined}>
          {actions}
        </div>
      )}
    </div>
  </header>
);
