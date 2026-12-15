import React from 'react';
import { Inbox } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { EmptyState, LoadingState } from './states';
import { useIsMobile } from './useMediaQuery';

export interface DataTableColumn<T> {
  key: string;
  header: React.ReactNode;
  render: (row: T) => React.ReactNode;
  align?: 'left' | 'right' | 'center';
  width?: string;
  /** Hide this column in the responsive card layout. */
  hideOnMobile?: boolean;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Accessible table name (rendered visually hidden). */
  caption: string;
  loading?: boolean;
  loadingLabel?: string;
  error?: React.ReactNode;
  empty?: React.ReactNode;
  /** When provided, rows become clickable (row actions must stopPropagation). */
  onRowOpen?: (row: T) => void;
  rowTestId?: (row: T) => string;
  /** Custom mobile card body; defaults to a label/value grid of columns. */
  renderMobileCard?: (row: T) => React.ReactNode;
  mobile?: 'cards' | 'scroll';
  density?: 'compact' | 'comfortable';
  testId?: string;
  footer?: React.ReactNode;
  className?: string;
}

const ALIGN_CLASS: Record<NonNullable<DataTableColumn<unknown>['align']>, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
};

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, label, summary';

/**
 * Shared V1 data table: desktop table + mobile cards, loading/error/empty
 * states, optional row-open, and a footer slot for pagination/load-more.
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  caption,
  loading = false,
  loadingLabel,
  error,
  empty,
  onRowOpen,
  rowTestId,
  renderMobileCard,
  mobile = 'cards',
  density = 'comfortable',
  testId,
  footer,
  className = '',
}: DataTableProps<T>) {
  const { t } = useInternalLanguage();
  const isMobile = useIsMobile();

  if (error) {
    return <div data-testid={testId ? `${testId}-error` : undefined}>{error}</div>;
  }
  if (loading && rows.length === 0) {
    return (
      <div className="fo-card p-4" data-testid={testId}>
        <LoadingState
          variant="table"
          label={loadingLabel ?? t('Loading…', '加载中…')}
          testId={testId ? `${testId}-loading` : undefined}
        />
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div data-testid={testId}>
        {empty ?? (
          <EmptyState
            icon={<Inbox className="h-5 w-5" />}
            title={t('No records', '暂无记录')}
            testId={testId ? `${testId}-empty` : undefined}
          />
        )}
      </div>
    );
  }

  const handleRowOpen = (row: T) => {
    if (onRowOpen) onRowOpen(row);
  };

  if (isMobile && mobile === 'cards') {
    const visibleColumns = columns.filter(column => !column.hideOnMobile);
    return (
      <div data-testid={testId} className={`space-y-2.5 ${className}`}>
        {loading && (
          <div className="text-[11px] text-[var(--muted)]" role="status">
            {loadingLabel ?? t('Refreshing…', '刷新中…')}
          </div>
        )}
        <ul className="space-y-2.5">
          {rows.map(row => {
            const key = rowKey(row);
            return (
              <li
                key={key}
                data-testid={rowTestId?.(row)}
                className={`fo-card p-3.5 ${onRowOpen ? 'cursor-pointer' : ''}`}
                onClick={onRowOpen ? () => handleRowOpen(row) : undefined}
              >
                {renderMobileCard ? (
                  renderMobileCard(row)
                ) : (
                  <dl className="space-y-1.5">
                    {visibleColumns.map((column, index) => (
                      <div
                        key={column.key}
                        className={index === 0 ? 'text-sm font-bold text-[var(--ink)]' : 'flex items-start justify-between gap-3 text-xs'}
                      >
                        {index === 0 ? (
                          <div className="min-w-0 break-words">{column.render(row)}</div>
                        ) : (
                          <>
                            <dt className="shrink-0 text-[var(--muted)]">{column.header}</dt>
                            <dd className={`min-w-0 break-words ${ALIGN_CLASS[column.align ?? 'left']}`}>
                              {column.render(row)}
                            </dd>
                          </>
                        )}
                      </div>
                    ))}
                  </dl>
                )}
              </li>
            );
          })}
        </ul>
        {footer && <div className="pt-1">{footer}</div>}
      </div>
    );
  }

  return (
    <div className={className} data-testid={testId}>
      <div className="fo-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="fo-table w-full">
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr>
                {columns.map(column => (
                  <th
                    key={column.key}
                    scope="col"
                    style={column.width ? { width: column.width } : undefined}
                    className={ALIGN_CLASS[column.align ?? 'left']}
                  >
                    {column.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const key = rowKey(row);
                return (
                  <tr
                    key={key}
                    data-testid={rowTestId?.(row)}
                    tabIndex={onRowOpen ? 0 : undefined}
                    onClick={
                      onRowOpen
                        ? event => {
                            const target = event.target as HTMLElement | null;
                            if (target?.closest(INTERACTIVE_SELECTOR)) return;
                            handleRowOpen(row);
                          }
                        : undefined
                    }
                    onKeyDown={
                      onRowOpen
                        ? event => {
                            if (event.key !== 'Enter' && event.key !== ' ') return;
                            const target = event.target as HTMLElement | null;
                            if (target !== event.currentTarget) return;
                            event.preventDefault();
                            handleRowOpen(row);
                          }
                        : undefined
                    }
                    className={onRowOpen ? 'cursor-pointer' : undefined}
                  >
                    {columns.map(column => (
                      <td
                        key={column.key}
                        className={`${ALIGN_CLASS[column.align ?? 'left']} ${
                          density === 'compact' ? '!py-2' : ''
                        } align-top`}
                      >
                        {column.render(row)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {footer && <div className="border-t border-[var(--line)] px-3 py-2.5">{footer}</div>}
      </div>
    </div>
  );
}
