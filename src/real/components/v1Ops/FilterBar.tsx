import React, { useId, useState } from 'react';
import { Filter, Search, SlidersHorizontal, X } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { useIsMobile } from './useMediaQuery';

export interface FilterBarSearch {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  testId?: string;
}

export interface FilterBarActiveChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export interface FilterBarProps {
  search?: FilterBarSearch;
  /** Filter controls (selects, checkboxes, date inputs). */
  filters?: React.ReactNode;
  active?: FilterBarActiveChip[];
  onClear?: () => void;
  clearLabel?: string;
  resultCount?: { visible: number; total: number; label: (visible: number, total: number) => string };
  actions?: React.ReactNode;
  mobileSheetLabels?: { open: string; apply: string; reset: string; title: string };
  testId?: string;
  className?: string;
}

/**
 * Shared V1 filter bar: search input, responsive filter controls (collapsible
 * on mobile), active-filter chips with removal, clear-all and result count.
 */
export const FilterBar: React.FC<FilterBarProps> = ({
  search,
  filters,
  active = [],
  onClear,
  clearLabel,
  resultCount,
  actions,
  mobileSheetLabels,
  testId,
  className = '',
}) => {
  const { t } = useInternalLanguage();
  const isMobile = useIsMobile();
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const panelId = useId();
  const hasFilters = Boolean(filters);
  const showMobileToggle = isMobile && hasFilters;
  const showClear = Boolean(onClear) && (active.length > 0 || Boolean(search?.value));

  return (
    <div
      data-testid={testId}
      className={`fo-card p-3 sm:p-4 ${className}`}
      role="search"
      aria-label={t('Filters', '筛选')}
    >
      <div className="flex flex-wrap items-center gap-2">
        {search && (
          <div className="relative min-w-0 flex-1 basis-[220px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search.value}
              onChange={event => search.onChange(event.target.value)}
              placeholder={search.placeholder}
              aria-label={search.ariaLabel}
              data-testid={search.testId ?? 'v1ops-filter-search'}
              className="fo-input !pl-8"
              autoComplete="off"
            />
          </div>
        )}
        {showMobileToggle && (
          <button
            type="button"
            onClick={() => setMobileFiltersOpen(open => !open)}
            aria-expanded={mobileFiltersOpen}
            aria-controls={panelId}
            data-testid={testId ? `${testId}-mobile-filters` : 'v1ops-filter-mobile-toggle'}
            className="fo-btn inline-flex min-h-[42px] items-center gap-1.5"
          >
            {mobileFiltersOpen ? (
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Filter className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {mobileFiltersOpen
              ? mobileSheetLabels?.apply ?? t('Apply', '应用')
              : mobileSheetLabels?.open ?? t('Filters', '筛选')}
          </button>
        )}
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>

      {hasFilters && (
        <div
          id={panelId}
          data-testid={testId ? `${testId}-filters` : 'v1ops-filter-filters'}
          className={`${
            showMobileToggle && !mobileFiltersOpen ? 'hidden' : 'mt-3 flex'
          } flex-wrap items-end gap-2.5`}
        >
          {filters}
          {showMobileToggle && (
            <button
              type="button"
              onClick={() => setMobileFiltersOpen(false)}
              className="fo-btn fo-btn-dark min-h-[42px]"
            >
              {mobileSheetLabels?.apply ?? t('Apply', '应用')}
            </button>
          )}
        </div>
      )}

      {(active.length > 0 || showClear || resultCount) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {active.map(chip => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.onRemove}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--subtle-bg)] px-2.5 text-[11px] font-semibold text-[var(--ink-soft)] hover:border-[var(--muted)]"
            >
              {chip.label}
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          ))}
          {showClear && onClear && (
            <button
              type="button"
              onClick={onClear}
              data-testid={testId ? `${testId}-clear` : 'v1ops-filter-clear'}
              className="min-h-[30px] rounded-full px-2 text-[11px] font-semibold text-[var(--muted)] underline underline-offset-2 hover:text-[var(--ink)]"
            >
              {clearLabel ?? mobileSheetLabels?.reset ?? t('Clear filters', '清除筛选')}
            </button>
          )}
          {resultCount && (
            <span
              data-testid={testId ? `${testId}-count` : 'v1ops-filter-count'}
              className="ml-auto text-[11px] text-[var(--muted)]"
              role="status"
            >
              {resultCount.label(resultCount.visible, resultCount.total)}
            </span>
          )}
        </div>
      )}
    </div>
  );
};
