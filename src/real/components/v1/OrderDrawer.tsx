import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Stable section keys shared by the internal and customer order drawer. */
export const ORDER_DRAWER_SECTION_KEYS = [
  'overview',
  'finance',
  'fulfillment',
  'documents',
  'afterSales',
  'logs',
] as const;
export type OrderSectionKey = (typeof ORDER_DRAWER_SECTION_KEYS)[number];

export interface OrderDrawerSection {
  key: string;
  label: string;
  /** Missing content renders an honest "not connected yet" placeholder. */
  content?: React.ReactNode;
  /** Optional badge, e.g. pending count. */
  badge?: React.ReactNode;
}

export interface OrderDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Called once after the drawer has fully closed (focus + scroll restored). */
  onClosed?: () => void;
  /** Root dialog test id; defaults to `order-detail-drawer`. */
  testId?: string;
  closeTestId?: string;
  closeLabel: string;
  /** Order number (mono) or dialog title. */
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Fixed header status badge(s) and orthogonal dimension badges. */
  status?: React.ReactNode;
  badges?: React.ReactNode;
  meta?: React.ReactNode;
  /** Fixed header actions (primary operations, etc.). */
  headerActions?: React.ReactNode;
  /** Tab slots. Overview always renders `children`. */
  sections?: OrderDrawerSection[];
  activeSection?: string;
  onSectionChange?: (key: string) => void;
  /** Sticky footer, e.g. primary action on mobile. */
  footer?: React.ReactNode;
  /** Overview content (also where the legacy `data-testid="order-detail"` lives). */
  children: React.ReactNode;
  placeholderLabel?: (section: OrderDrawerSection) => string;
}

/* ------------------------------------------------------------------ */
/* Deep-link helpers (`?order=<id>&section=<key>`)                     */
/* ------------------------------------------------------------------ */

export const ORDER_URL_PARAM = 'order';
export const ORDER_SECTION_PARAM = 'section';

export function readOrderUrl(): { orderId: string | null; section: string | null } {
  if (typeof window === 'undefined') return { orderId: null, section: null };
  const params = new URLSearchParams(window.location.search);
  const orderId = params.get(ORDER_URL_PARAM);
  const section = params.get(ORDER_SECTION_PARAM);
  return {
    orderId: orderId && orderId.trim() ? orderId.trim() : null,
    section: section && section.trim() ? section.trim() : null,
  };
}

/**
 * Keep `?order=<id>` and optional `?section=<key>` in sync with the drawer.
 * Other query parameters (e.g. `tab=orders`) are preserved. Opening pushes a
 * history entry so the browser Back button closes the drawer; closing replaces
 * the current entry and removes the params.
 */
export function writeOrderUrl(
  orderId: string | null,
  section?: string | null,
  mode: 'push' | 'replace' = 'replace'
): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const url = new URL(window.location.href);
  if (orderId) {
    url.searchParams.set(ORDER_URL_PARAM, orderId);
    url.searchParams.set('tab', url.searchParams.get('tab') || 'orders');
    if (section && section !== 'overview') url.searchParams.set(ORDER_SECTION_PARAM, section);
    else url.searchParams.delete(ORDER_SECTION_PARAM);
  } else {
    url.searchParams.delete(ORDER_URL_PARAM);
    url.searchParams.delete(ORDER_SECTION_PARAM);
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  try {
    if (mode === 'push') window.history.pushState({ orderId }, '', next);
    else window.history.replaceState({ orderId }, '', next);
  } catch {
    /* history may be unavailable in sandboxed frames */
  }
}

/* ------------------------------------------------------------------ */
/* Per-section error boundary: one failing panel never breaks the shell */
/* ------------------------------------------------------------------ */

class SectionErrorBoundary extends React.Component<
  { children: React.ReactNode; fallback: (message: string) => React.ReactNode },
  { error: string | null }
> {
  constructor(props: { children: React.ReactNode; fallback: (message: string) => React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : 'Section failed to render.' };
  }
  render() {
    if (this.state.error) return this.props.fallback(this.state.error);
    return this.props.children;
  }
}

/**
 * Unified order detail drawer shell for internal staff and customers.
 *
 * Structure: fixed header (order number, status, orthogonal badges, primary
 * actions, close) → scrollable tab bar → single independently scrolling body
 * with per-section error isolation → optional sticky footer. Mobile is
 * full-screen; desktop is a wide right-side panel. Keeps the legacy
 * `order-detail-drawer`, `order-detail-drawer-body`, `order-detail-drawer-overlay`
 * and `order-drawer-close` anchors.
 */
export const OrderDrawer: React.FC<OrderDrawerProps> = ({
  open,
  onClose,
  onClosed,
  testId = 'order-detail-drawer',
  closeTestId = 'order-drawer-close',
  closeLabel,
  title,
  subtitle,
  status,
  badges,
  meta,
  headerActions,
  sections,
  activeSection = 'overview',
  onSectionChange,
  footer,
  children,
  placeholderLabel,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const onClosedRef = useRef(onClosed);
  onCloseRef.current = onClose;
  onClosedRef.current = onClosed;
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    const body = document.body;
    const scrollY = window.scrollY;
    const previous = {
      overflow: body.style.overflow,
      paddingRight: body.style.paddingRight,
      position: body.style.position,
      top: body.style.top,
      width: body.style.width,
    };
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.width = '100%';
    body.style.overflow = 'hidden';
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;
    const focusTimer = window.setTimeout(() => {
      closeRef.current?.focus({ preventScroll: true });
    }, 20);
    return () => {
      window.clearTimeout(focusTimer);
      body.style.overflow = previous.overflow;
      body.style.paddingRight = previous.paddingRight;
      body.style.position = previous.position;
      body.style.top = previous.top;
      body.style.width = previous.width;
      window.scrollTo(0, scrollY);
      restoreRef.current?.focus?.({ preventScroll: true });
      restoreRef.current = null;
      onClosedRef.current?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        element => element.offsetParent !== null
      );
      if (!nodes.length) {
        event.preventDefault();
        panel.focus({ preventScroll: true });
        return;
      }
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        nodes[0].focus({ preventScroll: true });
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [open]);

  if (!open) return null;

  const tabs = sections && sections.length > 1 ? sections : [];
  const currentKey = tabs.some(tab => tab.key === activeSection) ? activeSection : (tabs[0]?.key ?? 'overview');
  const currentSection = tabs.find(tab => tab.key === currentKey);

  const selectTab = (key: string) => {
    onSectionChange?.(key);
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!tabs.length) return;
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else return;
    event.preventDefault();
    const next = tabs[nextIndex];
    selectTab(next.key);
    const target = panelRef.current?.querySelector<HTMLElement>(
      `[data-testid="order-drawer-tab-${next.key}"]`
    );
    target?.focus({ preventScroll: true });
  };

  const renderSectionBody = () => {
    if (currentKey === 'overview' || !currentSection) return children;
    if (currentSection.content !== undefined && currentSection.content !== null) {
      return (
        <SectionErrorBoundary
          fallback={message => (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
              <div className="font-bold">
                {placeholderLabel?.(currentSection) ?? 'This section could not be displayed.'}
              </div>
              <div className="mt-1 break-words text-[10px]">{message}</div>
            </div>
          )}
        >
          {currentSection.content}
        </SectionErrorBoundary>
      );
    }
    return (
      <div
        data-testid={`order-drawer-section-placeholder-${currentSection.key}`}
        className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-5 text-center text-xs text-slate-600"
      >
        <div className="font-bold text-slate-800">
          {placeholderLabel?.(currentSection) ??
            `${currentSection.label} is not connected yet. It will be provided by a later module.`}
        </div>
        <div className="mt-1 text-[11px] leading-relaxed text-slate-500">
          The drawer shell, deep link and section slot are ready. Existing order data and actions remain in Overview until the section panel is connected.
        </div>
      </div>
    );
  };

  return createPortal(
    <div className="fixed inset-0 z-[90]">
      <div
        aria-hidden="true"
        onClick={() => onCloseRef.current()}
        data-testid={`${testId}-overlay`}
        className="absolute inset-0 bg-slate-950/35"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
        data-order-drawer-kind={testId === 'order-detail-drawer' ? 'order' : 'customer'}
        className="absolute inset-y-0 right-0 flex h-full w-full flex-col bg-white shadow-2xl outline-none sm:w-[min(600px,92vw)]"
      >
        {/* Fixed header: status + identity + primary actions + close */}
        <div className="shrink-0 border-b border-slate-200 px-4 py-3 sm:px-5" data-testid="order-drawer-header">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                {status}
                <h2 id={titleId} className="break-all font-mono text-base font-extrabold leading-tight">
                  {title}
                </h2>
              </div>
              {subtitle && (
                <div className="mt-0.5 text-[11px] text-slate-500">{subtitle}</div>
              )}
              {badges && <div className="mt-1.5 flex flex-wrap items-center gap-1.5">{badges}</div>}
              {meta && <div className="mt-1 text-[11px] text-slate-500">{meta}</div>}
            </div>
            {headerActions && (
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {headerActions}
              </div>
            )}
            <button
              ref={closeRef}
              type="button"
              onClick={() => onCloseRef.current()}
              aria-label={closeLabel}
              data-testid={closeTestId}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable tab bar */}
        {tabs.length > 0 && (
          <div
            role="tablist"
            aria-label="Order sections"
            data-testid="order-drawer-tabs"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-[#fcfcfb] px-3 py-1.5 sm:px-4"
          >
            {tabs.map((tab, index) => {
              const selected = tab.key === currentKey;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  id={`order-drawer-tab-${tab.key}`}
                  aria-selected={selected}
                  aria-controls={bodyId}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => selectTab(tab.key)}
                  onKeyDown={event => handleTabKeyDown(event, index)}
                  data-testid={`order-drawer-tab-${tab.key}`}
                  className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[11px] font-bold transition-colors ${
                    selected
                      ? 'bg-[var(--ink)] text-white'
                      : 'text-[var(--muted)] hover:bg-slate-100 hover:text-[var(--ink)]'
                  }`}
                >
                  {tab.label}
                  {tab.badge}
                </button>
              );
            })}
          </div>
        )}

        {/* Independently scrolling content */}
        <div
          id={bodyId}
          role="tabpanel"
          aria-labelledby={tabs.length ? `order-drawer-tab-${currentKey}` : undefined}
          data-testid={`${testId}-body`}
          data-active-section={currentKey}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
        >
          {renderSectionBody()}
        </div>

        {footer && (
          <div
            data-testid="order-drawer-footer"
            className="shrink-0 border-t border-slate-200 bg-white px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5"
          >
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};
