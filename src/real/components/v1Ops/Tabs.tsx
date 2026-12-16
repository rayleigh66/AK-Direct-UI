import React from 'react';

export interface TabItem<T extends string = string> {
  key: T;
  label: React.ReactNode;
  count?: number;
  testId?: string;
  disabled?: boolean;
}

export interface TabsProps<T extends string = string> {
  tabs: Array<TabItem<T>>;
  active: T;
  onChange: (key: T) => void;
  ariaLabel: string;
  testId?: string;
  className?: string;
  /** Optional right-aligned content (e.g. refresh). */
  actions?: React.ReactNode;
}

/**
 * Shared V1 segmented tabs. Renders an accessible tablist; the active panel is
 * rendered by the caller with `role="tabpanel"` and `aria-labelledby`.
 */
export function Tabs<T extends string = string>({
  tabs,
  active,
  onChange,
  ariaLabel,
  testId,
  className = '',
  actions,
}: TabsProps<T>) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 ${className}`}>
      <div
        role="tablist"
        aria-label={ariaLabel}
        data-testid={testId}
        className="flex max-w-full gap-1 overflow-x-auto rounded-xl border border-[var(--line)] bg-white p-1"
      >
        {tabs.map(tab => {
          const selected = tab.key === active;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              id={`v1ops-tab-${tab.key}`}
              aria-selected={selected}
              aria-controls={`v1ops-panel-${tab.key}`}
              tabIndex={selected ? 0 : -1}
              disabled={tab.disabled}
              data-testid={tab.testId ?? `v1ops-tab-${tab.key}`}
              onClick={() => onChange(tab.key)}
              onKeyDown={event => {
                if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                event.preventDefault();
                const current = tabs.findIndex(item => item.key === active);
                if (current < 0) return;
                const delta = event.key === 'ArrowRight' ? 1 : -1;
                const next = tabs[(current + delta + tabs.length) % tabs.length];
                if (!next.disabled) onChange(next.key);
              }}
              className={`flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-bold transition-colors disabled:opacity-40 ${
                selected
                  ? 'bg-[var(--nav-active-bg)] text-white'
                  : 'text-[var(--muted)] hover:bg-[var(--subtle-bg)] hover:text-[var(--ink)]'
              }`}
            >
              {tab.label}
              {typeof tab.count === 'number' && tab.count > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold ${
                    selected ? 'bg-white/15 text-white' : 'bg-[var(--orange-pale)] text-[var(--orange-deep)]'
                  }`}
                >
                  {tab.count > 99 ? '99+' : tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export interface TabPanelProps {
  tabKey: string;
  children: React.ReactNode;
  testId?: string;
}

/** Panel paired with `Tabs`; use `hidden`? No — callers render one panel at a time. */
export const TabPanel: React.FC<TabPanelProps> = ({ tabKey, children, testId }) => (
  <div
    role="tabpanel"
    id={`v1ops-panel-${tabKey}`}
    aria-labelledby={`v1ops-tab-${tabKey}`}
    data-testid={testId}
  >
    {children}
  </div>
);
