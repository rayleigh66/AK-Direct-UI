import React, { useCallback, useEffect, useState } from 'react';
import { useInternalLanguage } from '../../internalLanguage';
import { listPolicyVersions } from '../../api/v1Pricing';
import type { PolicyVersionDto } from '../../typesV1Pricing';
import { describeUiError } from '../../components/v1/errors';
import {
  EmptyState,
  ErrorState,
  HistoryTimeline,
  LoadingState,
  ModalShell,
  StatusBadge,
  type AuditTimelineItem,
} from '../../components/v1';
import { formatEnglishDateTime } from '../../../utils/dateDisplay';

/* ------------------------------------------------------------------ */
/* Money & time helpers                                                */
/* ------------------------------------------------------------------ */

/** Format integer USD cents as `$12.34`; null/undefined → `—`. */
export function usd(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || Number.isNaN(Number(cents))) return '—';
  return `$${(Number(cents) / 100).toFixed(2)}`;
}

/** Parse a USD amount with up to 2 decimals into integer cents (or null). */
export function parseUsdToCents(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const cents = Math.round(Number(value) * 100);
  if (!Number.isFinite(cents) || cents <= 0) return null;
  return cents;
}

/** Basis points → editable percentage string, e.g. 500 → "5". */
export function bpToPercent(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return '';
  const percent = bp / 100;
  return Number.isInteger(percent) ? String(percent) : percent.toFixed(2);
}

/** Percentage string → basis points (e.g. "5" → 500). Returns null when invalid. */
export function percentToBp(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const bp = Math.round(Number(value) * 100);
  if (!Number.isFinite(bp) || bp < 0 || bp > 10_000) return null;
  return bp;
}

/** ISO instant → `YYYY-MM-DDTHH:mm` in UTC for `<input type="datetime-local">`. */
export function isoToUtcInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 16);
}

/** `YYYY-MM-DDTHH:mm` interpreted as UTC → ISO instant with `Z`. */
export function utcInputToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) return null;
  const date = new Date(`${trimmed}:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function formatUtc(iso: string | null | undefined): string {
  if (!iso) return '—';
  return formatEnglishDateTime(iso);
}

/* ------------------------------------------------------------------ */
/* Policy version history dialog (Tiers / Promotions / Exceptions)     */
/* ------------------------------------------------------------------ */

export interface PolicyHistoryDialogProps {
  open: boolean;
  onClose: () => void;
  policyType: 'TIER' | 'PROMOTION' | 'FLOOR_EXCEPTION' | 'BASE_PRICE' | 'FLOOR_PRICE';
  policyId: string | null;
  title: string;
  testId?: string;
}

/**
 * Read-only view over `GET /api/admin/pricing/policy-versions` for one policy
 * record. Snapshots are rendered as compact JSON; no edit/delete is possible.
 */
export const PolicyHistoryDialog: React.FC<PolicyHistoryDialogProps> = ({
  open,
  onClose,
  policyType,
  policyId,
  title,
  testId = 'policy-history-dialog',
}) => {
  const { t, language } = useInternalLanguage();
  const [versions, setVersions] = useState<PolicyVersionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!policyId) return;
    setLoading(true);
    setError('');
    try {
      const rows = await listPolicyVersions({ policyType, policyId, limit: 100 });
      setVersions(rows ?? []);
    } catch (err) {
      setError(describeUiError(err, language).message);
    } finally {
      setLoading(false);
    }
  }, [language, policyId, policyType]);

  useEffect(() => {
    if (open && policyId) void load();
  }, [open, policyId, load]);

  const items: AuditTimelineItem[] = versions.map(version => ({
    id: version.id,
    at: version.createdAt,
    actorLabel: version.createdBy,
    action: `${version.policyType} v${version.version}`,
    summary: (
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--muted)]">
          {t('Effective from', '生效时间')}: {formatUtc(version.effectiveFrom)}
        </div>
        <code className="block max-h-40 overflow-auto break-all whitespace-pre-wrap rounded-lg bg-[var(--subtle-bg)] p-2 font-mono text-[10px]">
          {JSON.stringify(version.snapshot, null, 2)}
        </code>
      </div>
    ),
    reason: version.reason,
    rawType: `${version.policyType} · ${version.policyId} · v${version.version}`,
  }));

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      labelledBy={`${testId}-title`}
      testId={testId}
      panelClassName="relative z-10 max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-2xl sm:rounded-2xl"
    >
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h2 id={`${testId}-title`} className="text-base font-extrabold">
            {title}
          </h2>
          <p className="mt-0.5 text-[11px] text-[var(--muted)]">
            {t('Append-only policy versions; historical deals and approvals are never rewritten.', '只追加的策略版本；不会改写历史成交与已审批记录。')}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          data-testid={`${testId}-close`}
          className="min-h-[36px] rounded-lg border border-slate-300 px-3 text-[11px] font-bold"
        >
          {t('Close', '关闭')}
        </button>
      </div>
      {loading ? (
        <LoadingState label={t('Loading policy versions…', '正在加载策略版本…')} />
      ) : error ? (
        <ErrorState
          message={error}
          onRetry={() => void load()}
          retryLabel={t('Retry', '重试')}
          testId={`${testId}-error`}
        />
      ) : items.length === 0 ? (
        <EmptyState
          compact
          title={t('No policy versions recorded yet', '尚无策略版本记录')}
          description={t('Versions are recorded when this configuration changes.', '该配置发生变更时会记录版本快照。')}
          testId={`${testId}-empty`}
        />
      ) : (
        <HistoryTimeline
          items={items}
          loadingLabel={t('Loading policy versions…', '正在加载策略版本…')}
          testId={`${testId}-timeline`}
        />
      )}
    </ModalShell>
  );
};

/** Small inline permission/gate hint used by pricing views. */
export const PricingGateNotice: React.FC<{
  title: string;
  required: string;
  message: string;
  testId?: string;
}> = ({ title, required, message, testId }) => (
  <div
    data-testid={testId ?? 'pricing-gate'}
    className="rounded-2xl border border-slate-200 bg-white p-5 text-xs text-slate-700 shadow-[var(--shadow)]"
  >
    <div className="flex items-start gap-2.5">
      <StatusBadge tone="warning" label={title} language="en" />
      <div className="min-w-0 flex-1">
        <div className="leading-relaxed">{message}</div>
        <code className="mt-1.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
          {required}
        </code>
      </div>
    </div>
  </div>
);
