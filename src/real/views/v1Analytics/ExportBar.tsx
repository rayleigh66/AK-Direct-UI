import React, { useState } from 'react';
import { Download, FileSpreadsheet, History, RefreshCw } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import {
  downloadExportJob,
  listExportJobs,
  newIdempotencyKey,
} from '../../api/v1Analytics';
import type {
  ExportFormat,
  ExportJobCreateResult,
  ExportJobDto,
  ExportReportType,
} from '../../typesV1Analytics';
import { Modal } from '../../components/v1Ops/Modal';
import { DataTable } from '../../components/v1Ops/DataTable';
import { StatusBadge } from '../../components/v1Ops/StatusBadge';
import { EmptyState, ErrorState, InlineAlert } from '../../components/v1Ops/states';
import { useAsyncData } from '../../components/v1Ops/useAsyncData';
import { errorTechnical, opsErrorMessage } from '../../components/v1Ops/errors';
import { formatBytes, formatUtcDateTime } from './period';

/* -------------------------------------------------------------------------- */
/* Export job history (own exports only; scoped by the backend)               */
/* -------------------------------------------------------------------------- */

export interface ExportJobsPanelProps {
  reportType?: ExportReportType;
  refreshToken?: number;
  limit?: number;
  testId?: string;
  /** Report types the current user may download (defaults to backend checks). */
  onDownloaded?: (job: ExportJobDto) => void;
}

export const ExportJobsPanel: React.FC<ExportJobsPanelProps> = ({
  reportType,
  refreshToken = 0,
  limit = 50,
  testId = 'export-jobs',
  onDownloaded,
}) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const state = useAsyncData(() => listExportJobs({ reportType, limit }), [reportType, refreshToken, limit]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const jobs = state.data?.exports ?? [];

  const download = async (job: ExportJobDto) => {
    if (busyId) return;
    setBusyId(job.id);
    setError('');
    setNotice('');
    try {
      const name = await downloadExportJob(job.id, job.downloadPath);
      setNotice(t(`Downloaded ${name}.`, `已下载 ${name}。`));
      onDownloaded?.(job);
    } catch (err) {
      setError(opsErrorMessage(err, ti));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div data-testid={testId} className="space-y-2.5">
      {notice && (
        <InlineAlert tone="success" live="polite" testId={`${testId}-notice`}>
          {notice}
        </InlineAlert>
      )}
      {error && (
        <InlineAlert tone="danger" live="assertive" testId={`${testId}-error`}>
          {error}
        </InlineAlert>
      )}
      {state.error ? (
        <ErrorState
          message={opsErrorMessage(state.error, ti)}
          technicalDetail={errorTechnical(state.error)}
          onRetry={state.reload}
          testId={`${testId}-error-state`}
        />
      ) : (
        <DataTable<ExportJobDto>
          testId={`${testId}-table`}
          caption={t('Export history', '导出记录')}
          loading={state.loading && jobs.length === 0}
          columns={[
            {
              key: 'type',
              header: t('Report', '报表'),
              render: job => (
                <div className="min-w-0">
                  <div className="font-mono text-[11px] font-semibold">{job.reportType}</div>
                  <div className="text-[10px] text-[var(--muted)]">
                    {job.format} · {job.scope === 'ALL' ? t('All scope', '全部范围') : t('Own scope', '本人范围')}
                  </div>
                </div>
              ),
            },
            {
              key: 'status',
              header: t('Status', '状态'),
              render: job => (
                <StatusBadge
                  value={job.status}
                  tone={job.status === 'completed' ? 'success' : job.status === 'failed' || job.status === 'expired' ? 'danger' : 'warning'}
                  testId={`${testId}-status-${job.id}`}
                />
              ),
            },
            {
              key: 'rows',
              header: t('Rows', '行数'),
              render: job => <span className="tabular-nums text-[11px]">{job.rowCount ?? '—'}</span>,
            },
            {
              key: 'size',
              header: t('Size', '大小'),
              hideOnMobile: true,
              render: job => <span className="tabular-nums text-[11px]">{formatBytes(job.byteSize)}</span>,
            },
            {
              key: 'created',
              header: t('Created', '创建时间'),
              render: job => <span className="text-[11px]">{formatUtcDateTime(job.createdAt, zh)}</span>,
            },
            {
              key: 'expires',
              header: t('Expires', '过期时间'),
              hideOnMobile: true,
              render: job => <span className="text-[11px]">{formatUtcDateTime(job.expiresAt, zh)}</span>,
            },
            {
              key: 'actions',
              header: '',
              align: 'right',
              render: job => (
                <button
                  type="button"
                  onClick={() => void download(job)}
                  disabled={busyId !== null || job.status !== 'completed'}
                  data-testid={`${testId}-download-${job.id}`}
                  className="fo-btn inline-flex min-h-[34px] items-center gap-1 !px-2.5 !text-[11px] disabled:opacity-40"
                >
                  {busyId === job.id ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : (
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {t('Download', '下载')}
                </button>
              ),
            },
          ]}
          rows={jobs}
          rowKey={job => job.id}
          rowTestId={job => `${testId}-row-${job.id}`}
          footer={
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--muted)]">
                {t(
                  'Only your own exports are listed. Files are kept for 7 days; expired files must be regenerated.',
                  '仅列出你本人的导出记录。文件保留 7 天，过期后需重新生成。'
                )}
              </span>
              <button
                type="button"
                onClick={state.reload}
                disabled={state.loading}
                data-testid={`${testId}-refresh`}
                className="fo-btn inline-flex min-h-[36px] items-center gap-1.5 !text-[11px] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${state.loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                {t('Refresh', '刷新')}
              </button>
            </div>
          }
          empty={
            <EmptyState
              icon={<FileSpreadsheet className="h-5 w-5" />}
              title={t('No exports yet', '暂无导出记录')}
              description={t(
                'Exports you create appear here with row counts and expiry so you can download them again while they are retained.',
                '你创建的导出会显示在这里（含行数与过期时间），可在保留期内再次下载。'
              )}
              testId={`${testId}-empty`}
            />
          }
        />
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Export bar: CSV/XLSX create + immediate download + history dialog          */
/* -------------------------------------------------------------------------- */

export interface ExportBarProps {
  canExport: boolean;
  permissionHint?: string;
  reportLabel: string;
  reportType: ExportReportType;
  /** Creates the export job; parent closes over the current filters/scope. */
  create: (format: ExportFormat, idempotencyKey: string) => Promise<ExportJobCreateResult>;
  testId?: string;
  disabled?: boolean;
  onExported?: (job: ExportJobDto) => void;
}

/**
 * P30/P35 export controls: choose CSV/XLSX, create the export (synchronous on
 * the server; 20,000 rows for analytics / 50,000 for audit), download the
 * private file through an authenticated fetch and keep an export-history
 * dialog. Unauthorised users see a permission hint instead of a fake button.
 */
export const ExportBar: React.FC<ExportBarProps> = ({
  canExport,
  permissionHint,
  reportLabel,
  reportType,
  create,
  testId = 'export',
  disabled = false,
  onExported,
}) => {
  const { t: ti, language } = useInternalLanguage();
  const zh = language === 'zh';
  const t = (en: string, cn: string) => ti(en, cn);
  const [format, setFormat] = useState<ExportFormat>('CSV');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyToken, setHistoryToken] = useState(0);

  const runExport = async () => {
    if (busy || !canExport || disabled) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await create(format, newIdempotencyKey('export'));
      const job = result.export;
      setHistoryToken(token => token + 1);
      onExported?.(job);
      try {
        await downloadExportJob(job.id, job.downloadPath);
        setNotice(
          result.idempotentReplay
            ? t(
                `Existing export reused (${job.rowCount ?? 0} rows) and downloaded.`,
                `已复用相同参数的导出（${job.rowCount ?? 0} 行）并开始下载。`
              )
            : t(
                `Export created (${job.rowCount ?? 0} rows, ${format}) and download started.`,
                `导出已生成（${job.rowCount ?? 0} 行，${format}）并开始下载。`
              )
        );
      } catch (downloadError) {
        setError(
          t(
            `Export created (${job.rowCount ?? 0} rows) but the download failed: `,
            `导出已生成（${job.rowCount ?? 0} 行），但下载失败：`
          ) + opsErrorMessage(downloadError, ti)
        );
      }
    } catch (err) {
      setError(opsErrorMessage(err, ti));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid={testId} className="flex flex-wrap items-center gap-2">
      {canExport ? (
        <>
          <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--muted)]">
            <span className="sr-only">{t('Export format', '导出格式')}</span>
            <select
              value={format}
              onChange={event => setFormat(event.target.value as ExportFormat)}
              disabled={busy || disabled}
              aria-label={t('Export format', '导出格式')}
              data-testid={`${testId}-format`}
              className="fo-input !h-10 !min-h-[40px] !w-auto !py-1 !text-[11px]"
            >
              <option value="CSV">CSV</option>
              <option value="XLSX">XLSX</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => void runExport()}
            disabled={busy || disabled}
            data-testid={`${testId}-run`}
            className="fo-btn fo-btn-primary inline-flex min-h-[40px] items-center gap-1.5 disabled:opacity-50"
          >
            {busy ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {busy
              ? t('Generating…', '正在生成…')
              : t(`Export ${reportLabel}`, `导出${reportLabel}`)}
          </button>
          <button
            type="button"
            onClick={() => {
              setHistoryToken(token => token + 1);
              setHistoryOpen(true);
            }}
            data-testid={`${testId}-history`}
            className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Export history', '导出记录')}
          </button>
        </>
      ) : (
        <span className="text-[11px] text-[var(--muted)]" data-testid={`${testId}-no-permission`}>
          {permissionHint ??
            t(
              'You do not have analytics.export permission, so exports are not available.',
              '当前账户没有 analytics.export 权限，无法导出。'
            )}
        </span>
      )}

      {notice && (
        <div aria-live="polite" className="w-full" data-testid={`${testId}-notice`}>
          <InlineAlert tone="success">{notice}</InlineAlert>
        </div>
      )}
      {error && (
        <div role="alert" className="w-full" data-testid={`${testId}-error`}>
          <InlineAlert tone="danger">{error}</InlineAlert>
        </div>
      )}

      <Modal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title={t('Export history', '导出记录')}
        description={t(
          'Exports are generated synchronously and are private to your account. Files are kept for 7 days; row limits apply (analytics 20,000, audit 50,000).',
          '导出为同步生成，仅本人可见。文件保留 7 天；行数上限：经营 20,000 行、审计 50,000 行。'
        )}
        size="lg"
        testId={`${testId}-history-modal`}
        footer={
          <button type="button" onClick={() => setHistoryOpen(false)} className="fo-btn min-h-[42px]">
            {t('Close', '关闭')}
          </button>
        }
      >
        <ExportJobsPanel reportType={reportType} refreshToken={historyToken} testId={`${testId}-jobs`} />
      </Modal>
    </div>
  );
};
