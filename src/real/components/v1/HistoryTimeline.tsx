import React from 'react';
import { History } from 'lucide-react';
import { formatEnglishDateTime } from '../../../utils/dateDisplay';
import { EmptyState, ErrorState, LoadingState } from './StateBlocks';

export interface AuditTimelineChange {
  field: string;
  label: string;
  before?: React.ReactNode;
  after?: React.ReactNode;
}

export interface AuditTimelineItem {
  id: string;
  at: string;
  actorLabel?: string;
  actorRole?: string;
  system?: boolean;
  action: string;
  summary?: React.ReactNode;
  reason?: string | null;
  changes?: AuditTimelineChange[];
  sourceLabel?: React.ReactNode;
  rawType?: string;
  archived?: boolean;
}

export interface HistoryTimelineProps {
  items: AuditTimelineItem[];
  direction?: 'desc' | 'asc';
  loading?: boolean;
  loadingLabel?: string;
  error?: React.ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  empty?: React.ReactNode;
  filters?: React.ReactNode;
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  loadMoreLabel?: string;
  formatTime?: (iso: string) => string;
  testId?: string;
}

const renderValue = (value: React.ReactNode, language?: never) => {
  if (value === null || value === undefined || value === '') {
    return <span className="text-[var(--muted)]">—</span>;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return <span className="break-words">{String(value)}</span>;
  }
  return <>{value}</>;
};

/** Read-only audit/change timeline with before→after diffs and pagination. */
export const HistoryTimeline: React.FC<HistoryTimelineProps> = ({
  items,
  direction = 'desc',
  loading = false,
  loadingLabel,
  error,
  onRetry,
  retryLabel,
  empty,
  filters,
  hasMore = false,
  onLoadMore,
  loadingMore = false,
  loadMoreLabel = 'Load more',
  formatTime,
  testId = 'history-timeline',
}) => {
  const ordered = direction === 'asc' ? items : [...items].reverse();
  const fmt = formatTime ?? formatEnglishDateTime;
  return (
    <div data-testid={testId} className="min-w-0">
      {filters && <div className="mb-3 flex flex-wrap items-center gap-2">{filters}</div>}
      {loading && <LoadingState label={loadingLabel ?? 'Loading history…'} variant="section" testId={`${testId}-loading`} />}
      {!loading && error && (
        <ErrorState message={typeof error === 'string' ? error : 'Failed to load history.'} onRetry={onRetry} retryLabel={retryLabel} testId={`${testId}-error`} />
      )}
      {!loading && !error && !ordered.length && (empty ?? (
        <EmptyState title="No history yet" icon={<History className="h-4 w-4" />} compact testId={`${testId}-empty`} />
      ))}
      {!loading && !error && ordered.length > 0 && (
        <>
          <ol className="relative space-y-3 border-l border-[var(--line)] pl-4">
            {ordered.map(item => (
              <li key={item.id} data-testid={`${testId}-item`} className="relative">
                <span
                  aria-hidden="true"
                  className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full border-2 border-white bg-[var(--orange)]"
                />
                <div className="rounded-xl border border-[var(--line)] bg-white p-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-xs font-bold text-[var(--ink)]">{item.action}</span>
                    {item.sourceLabel}
                    {item.archived && (
                      <span className="rounded-full border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-600">
                        Archived
                      </span>
                    )}
                    <time className="ml-auto font-mono text-[10px] text-[var(--muted)]" dateTime={item.at}>
                      {fmt(item.at)}
                    </time>
                  </div>
                  {(item.actorLabel || item.actorRole) && (
                    <div className="mt-1 text-[11px] text-[var(--muted)]">
                      {item.actorLabel ?? (item.system ? 'System' : '')}
                      {item.actorRole ? ` · ${item.actorRole}` : ''}
                    </div>
                  )}
                  {item.summary && <div className="mt-1.5 text-[11px] leading-relaxed text-[var(--ink-soft)]">{item.summary}</div>}
                  {item.reason && (
                    <div className="mt-1.5 rounded-lg bg-[var(--subtle-bg)] px-2 py-1.5 text-[11px] text-[var(--ink-soft)]">
                      <span className="font-bold">Reason: </span>
                      <span className="break-words">{item.reason}</span>
                    </div>
                  )}
                  {item.changes && item.changes.length > 0 && (
                    <dl className="mt-2 space-y-1.5">
                      {item.changes.map(change => (
                        <div
                          key={change.field}
                          className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg border border-[var(--line)] bg-[#fcfcfb] px-2 py-1.5 text-[11px]"
                        >
                          <dt className="shrink-0 font-bold text-[var(--ink-soft)]">{change.label}</dt>
                          <dd className="m-0 flex min-w-0 flex-1 flex-wrap items-baseline gap-1 break-all">
                            <span className="rounded bg-rose-50 px-1 py-0.5 text-rose-900 line-through decoration-rose-300">
                              {renderValue(change.before)}
                            </span>
                            <span aria-hidden="true" className="text-[var(--muted)]">→</span>
                            <span className="rounded bg-emerald-50 px-1 py-0.5 text-emerald-900">
                              {renderValue(change.after)}
                            </span>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {item.rawType && (
                    <details className="mt-1.5 text-[10px] text-[var(--muted)]">
                      <summary className="cursor-pointer">Technical detail</summary>
                      <code className="mt-1 block break-all font-mono">{item.rawType}</code>
                    </details>
                  )}
                </div>
              </li>
            ))}
          </ol>
          {hasMore && onLoadMore && (
            <div className="mt-3 flex justify-center">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={loadingMore}
                data-testid={`${testId}-more`}
                className="min-h-[38px] rounded-[10px] border border-slate-300 bg-white px-4 text-xs font-bold disabled:opacity-50"
              >
                {loadingMore ? `${loadMoreLabel}…` : loadMoreLabel}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
