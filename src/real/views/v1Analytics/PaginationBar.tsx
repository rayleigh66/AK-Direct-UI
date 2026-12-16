import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';

export interface PaginationBarProps {
  page: number;
  pageSize: number;
  total: number;
  hasMore?: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
  labels?: {
    previous: string;
    next: string;
    range: (from: number, to: number, total: number) => string;
    pageSize: string;
  };
  testId?: string;
  className?: string;
}

/**
 * Shared pagination bar for the analytics/audit tables. Uses server-reported
 * `total`/`hasMore`; shows an explicit range ("1–25 of 120") and disables
 * prev/next instead of silently clamping.
 */
export const PaginationBar: React.FC<PaginationBarProps> = ({
  page,
  pageSize,
  total,
  hasMore,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [25, 50, 100],
  labels,
  testId = 'pagination',
  className = '',
}) => {
  const { t: ti } = useInternalLanguage();
  const t = (en: string, zh: string) => ti(en, zh);
  if (total <= 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const canPrev = page > 1;
  const canNext = hasMore ?? page * pageSize < total;
  const rangeLabel = labels?.range
    ? labels.range(from, to, total)
    : t(`${from}–${to} of ${total}`, `第 ${from}–${to} 条，共 ${total} 条`);

  return (
    <div
      data-testid={testId}
      className={`flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-3 py-2.5 text-[11px] ${className}`}
    >
      <span className="text-[var(--muted)]" data-testid={`${testId}-info`}>
        {rangeLabel}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {onPageSizeChange && (
          <label className="flex items-center gap-1.5 text-[var(--muted)]">
            {labels?.pageSize ?? t('Rows per page', '每页条数')}
            <select
              value={pageSize}
              onChange={event => onPageSizeChange(Number(event.target.value))}
              data-testid={`${testId}-size`}
              aria-label={labels?.pageSize ?? t('Rows per page', '每页条数')}
              className="fo-input !h-9 !min-h-[36px] !w-auto !py-1 !text-[11px]"
            >
              {pageSizeOptions.map(size => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onPageChange(page - 1)}
            disabled={!canPrev}
            data-testid={`${testId}-prev`}
            aria-label={labels?.previous ?? t('Previous page', '上一页')}
            className="fo-btn inline-flex min-h-[36px] items-center gap-1 !px-2.5 !text-[11px] disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {labels?.previous ?? t('Previous', '上一页')}
          </button>
          <span className="tabular-nums font-semibold text-[var(--ink-soft)]" data-testid={`${testId}-page`}>
            {page}
          </span>
          <button
            type="button"
            onClick={() => onPageChange(page + 1)}
            disabled={!canNext}
            data-testid={`${testId}-next`}
            aria-label={labels?.next ?? t('Next page', '下一页')}
            className="fo-btn inline-flex min-h-[36px] items-center gap-1 !px-2.5 !text-[11px] disabled:opacity-40"
          >
            {labels?.next ?? t('Next', '下一页')}
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};
