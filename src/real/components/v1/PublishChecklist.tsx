import React from 'react';
import { CheckCircle2, CircleAlert, CircleX } from 'lucide-react';

export interface PublishBlocker {
  code: string;
  label: string;
  target?: string;
}

export interface PublishChecklistProps {
  /** Server-authoritative blockers; empty means publishable. */
  blockers: PublishBlocker[];
  /** Optional extra blockers returned by a failed publish request. */
  serverBlockers?: PublishBlocker[];
  ready?: boolean;
  language: 'en' | 'zh';
  title?: string;
  onFix?: (blocker: PublishBlocker) => void;
  testId?: string;
}

const tr = (lang: 'en' | 'zh', en: string, zh: string) => (lang === 'zh' ? zh : en);

/**
 * Publish-readiness checklist rendered from server-derived blockers. The UI
 * never treats its local checklist as authority: the publish request still
 * re-validates on the server and returns specific error codes.
 */
export const PublishChecklist: React.FC<PublishChecklistProps> = ({
  blockers,
  serverBlockers = [],
  ready,
  language,
  title,
  onFix,
  testId = 'publish-checklist',
}) => {
  const all = [...blockers, ...serverBlockers.filter(b => !blockers.some(x => x.code === b.code))];
  const isReady = (ready ?? all.length === 0) && all.length === 0;
  return (
    <div data-testid={testId} className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold text-[var(--ink)]">
          {title ?? tr(language, 'Publish readiness', '发布检查')}
        </span>
        {all.length === 0 ? (
          <span
            data-testid={`${testId}-ready`}
            className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800"
          >
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            {isReady
              ? tr(language, 'Ready to publish', '满足发布条件')
              : tr(language, 'No blockers reported', '未发现缺失项')}
          </span>
        ) : (
          <span
            data-testid={`${testId}-blocked`}
            className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900"
          >
            <CircleAlert className="h-3 w-3" aria-hidden="true" />
            {tr(language, `${all.length} blocker(s)`, `${all.length} 项缺失`)}
          </span>
        )}
      </div>
      {all.length > 0 && (
        <ul className="space-y-1.5" data-testid={`${testId}-blockers`}>
          {all.map((blocker, index) => (
            <li
              key={`${blocker.code}-${blocker.target ?? index}`}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2 text-[11px] text-amber-900"
            >
              <CircleX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words">{blocker.label}</span>
              {blocker.target && (
                <code className="rounded bg-white/70 px-1 py-0.5 font-mono text-[10px]">{blocker.target}</code>
              )}
              {onFix && (
                <button
                  type="button"
                  onClick={() => onFix(blocker)}
                  className="min-h-[32px] shrink-0 rounded-lg border border-amber-300 bg-white px-2.5 text-[10px] font-bold text-amber-900"
                >
                  {tr(language, 'Fix', '去修复')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {all.length === 0 && (
        <p className="text-[11px] leading-relaxed text-[var(--muted)]">
          {tr(
            language,
            'Publishing requires at least one active SKU, a primary image, and a bound image for every active SKU. The server re-checks these rules on publish.',
            '发布需满足：至少一个启用中的 SKU、已设置主图、每个启用中的 SKU 都已绑定图片。服务端会在发布时再次校验。'
          )}
        </p>
      )}
    </div>
  );
};
