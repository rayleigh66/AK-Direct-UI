import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';

export interface DataTableColumn<T> {
  key: string;
  header: React.ReactNode;
  render: (row: T) => React.ReactNode;
  align?: 'left' | 'right' | 'center';
  width?: string;
  /** Hidden on narrow screens in the desktop table (mobile cards still show all fields). */
  hideOnMobile?: boolean;
  sortable?: boolean;
  className?: string;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  caption: string;
  loading?: boolean;
  loadingLabel?: string;
  error?: React.ReactNode;
  empty?: React.ReactNode;
  onRowOpen?: (row: T) => void;
  rowTestId?: (row: T) => string;
  rowClassName?: (row: T) => string;
  mobile?: 'cards' | 'scroll';
  renderMobileCard?: (row: T) => React.ReactNode;
  density?: 'compact' | 'comfortable';
  selectedKeys?: string[];
  onSelectionChange?: (keys: string[]) => void;
  selectable?: boolean;
  selectLabel?: string;
  sort?: { key: string; direction: 'asc' | 'desc' } | null;
  onSortChange?: (next: { key: string; direction: 'asc' | 'desc' } | null) => void;
  footer?: React.ReactNode;
  testId?: string;
}

const ALIGN: Record<'left' | 'right' | 'center', string> = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
};

/**
 * Responsive data table: sticky header, row selection, optional sorting,
 * error/loading/empty states, and mobile card or horizontal-scroll modes.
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
  rowClassName,
  mobile = 'scroll',
  renderMobileCard,
  density = 'compact',
  selectedKeys,
  onSelectionChange,
  selectable = false,
  selectLabel,
  sort,
  onSortChange,
  footer,
  testId,
}: DataTableProps<T>) {
  const selected = new Set(selectedKeys ?? []);
  const allSelected = rows.length > 0 && rows.every(row => selected.has(rowKey(row)));
  const someSelected = rows.some(row => selected.has(rowKey(row)));

  const toggleAll = () => {
    if (!onSelectionChange) return;
    onSelectionChange(allSelected ? [] : rows.map(rowKey));
  };
  const toggleRow = (key: string) => {
    if (!onSelectionChange) return;
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onSelectionChange(Array.from(next));
  };

  const handleSort = (column: DataTableColumn<T>) => {
    if (!column.sortable || !onSortChange) return;
    if (!sort || sort.key !== column.key) {
      onSortChange({ key: column.key, direction: 'asc' });
    } else if (sort.direction === 'asc') {
      onSortChange({ key: column.key, direction: 'desc' });
    } else {
      onSortChange(null);
    }
  };

  const pad = density === 'compact' ? 'px-3 py-2.5' : 'px-3 py-3.5';
  const useCards = mobile === 'cards' && !!renderMobileCard;

  return (
    <div data-testid={testId} className="min-w-0">
      {error && <div className="mb-2">{error}</div>}
      {useCards && (
        <div className="space-y-2 sm:hidden">
          {loading && (
            <div role="status" className="space-y-2">
              {loadingLabel && <span className="sr-only">{loadingLabel}</span>}
              {[0, 1, 2].map(index => (
                <div key={index} aria-hidden="true" className="h-20 animate-pulse rounded-xl bg-slate-100" />
              ))}
            </div>
          )}
          {!loading && rows.map(row => (
            <div key={rowKey(row)} data-testid={rowTestId ? `${rowTestId(row)}-mobile` : undefined}>
              {renderMobileCard!(row)}
            </div>
          ))}
          {!loading && !rows.length && empty}
        </div>
      )}
      <div className={useCards ? 'hidden sm:block' : ''}>
        <div className="overflow-x-auto rounded-xl border border-[var(--line)]">
          <table className="w-full border-collapse text-xs" data-testid={testId ? `${testId}-table` : undefined}>
            <caption className="sr-only">{caption}</caption>
            <thead className="sticky top-0 z-[1] bg-[var(--table-head-bg)] text-[10px] uppercase tracking-[0.06em] text-[var(--muted)]">
              <tr>
                {selectable && (
                  <th scope="col" className={`${pad} w-9`}>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={element => {
                        if (element) element.indeterminate = someSelected && !allSelected;
                      }}
                      onChange={toggleAll}
                      aria-label={selectLabel ?? 'Select all rows'}
                      disabled={!rows.length}
                    />
                  </th>
                )}
                {columns.map(column => {
                  const activeSort = sort?.key === column.key ? sort.direction : null;
                  return (
                    <th
                      key={column.key}
                      scope="col"
                      style={column.width ? { width: column.width } : undefined}
                      className={`${pad} font-bold ${ALIGN[column.align ?? 'left']} ${
                        column.hideOnMobile ? 'hidden lg:table-cell' : ''
                      }`}
                    >
                      {column.sortable && onSortChange ? (
                        <button
                          type="button"
                          onClick={() => handleSort(column)}
                          aria-label={
                            typeof column.header === 'string'
                              ? `Sort by ${column.header}`
                              : 'Sort column'
                          }
                          className="inline-flex items-center gap-1 font-bold uppercase tracking-[0.06em] hover:text-[var(--ink)]"
                        >
                          {column.header}
                          {activeSort === 'asc' ? (
                            <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          ) : activeSort === 'desc' ? (
                            <ArrowDown className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ArrowUpDown className="h-3 w-3 opacity-50" aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        column.header
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {loading &&
                Array.from({ length: 3 }).map((_, index) => (
                  <tr key={`loading-${index}`} aria-hidden="true" className="border-t border-[var(--line)]">
                    {selectable && <td className={pad} />}
                    {columns.map(column => (
                      <td key={column.key} className={pad}>
                        <div className="h-3.5 animate-pulse rounded bg-slate-100" />
                      </td>
                    ))}
                  </tr>
                ))}
              {!loading &&
                rows.map(row => {
                  const key = rowKey(row);
                  return (
                    <tr
                      key={key}
                      data-testid={rowTestId?.(row)}
                      onClick={onRowOpen ? () => onRowOpen(row) : undefined}
                      className={`border-t border-[var(--line)] transition-colors hover:bg-[#fafaf8] ${
                        onRowOpen ? 'cursor-pointer' : ''
                      } ${rowClassName?.(row) ?? ''}`}
                    >
                      {selectable && (
                        <td className={`${pad} align-top`}>
                          <input
                            type="checkbox"
                            checked={selected.has(key)}
                            onChange={() => toggleRow(key)}
                            onClick={event => event.stopPropagation()}
                            aria-label={`${selectLabel ?? 'Select row'} ${key}`}
                          />
                        </td>
                      )}
                      {columns.map(column => (
                        <td
                          key={column.key}
                          className={`${pad} align-top ${ALIGN[column.align ?? 'left']} ${
                            column.hideOnMobile ? 'hidden lg:table-cell' : ''
                          } ${column.className ?? ''}`}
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
        {!loading && !rows.length && (
          <div className="mt-2">{empty ?? <div className="py-6 text-center text-xs text-[var(--muted)]">No rows.</div>}</div>
        )}
        {footer && <div className="mt-2 flex flex-wrap items-center justify-between gap-2">{footer}</div>}
      </div>
    </div>
  );
}
