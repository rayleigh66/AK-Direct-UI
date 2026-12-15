import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** Default false: destructive dialogs must not close by accidental overlay click. */
  closeOnOverlay?: boolean;
  closeOnEscape?: boolean;
  /** While busy (e.g. a request is in flight), Esc/overlay/X are disabled. */
  busy?: boolean;
  testId?: string;
  closeTestId?: string;
  closeLabel?: string;
  hideCloseButton?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** alertdialog for confirmations, dialog for forms. */
  role?: 'dialog' | 'alertdialog';
  bodyTestId?: string;
  bodyClassName?: string;
}

const SIZE_CLASS: Record<NonNullable<ModalProps['size']>, string> = {
  sm: 'sm:max-w-md',
  md: 'sm:max-w-lg',
  lg: 'sm:max-w-2xl',
};

function focusableIn(scope: HTMLElement | null): HTMLElement[] {
  if (!scope) return [];
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(element => {
    if (element.hasAttribute('disabled')) return false;
    if (element.getAttribute('aria-hidden') === 'true') return false;
    if (element.tabIndex === -1 && !element.hasAttribute('tabindex')) return false;
    return true;
  });
}

/**
 * Shared V1 modal primitive: portal, focus trap, Esc/overlay rules, body
 * scroll lock, focus restore and mobile bottom-sheet layout. Used by
 * ConfirmDialog, StepUpDialog, credential delivery and form dialogs.
 */
export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  closeOnOverlay = false,
  closeOnEscape = true,
  busy = false,
  testId,
  closeTestId,
  closeLabel = 'Close',
  hideCloseButton = false,
  initialFocusRef,
  role = 'dialog',
  bodyTestId,
  bodyClassName = '',
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const closeOnEscapeRef = useRef(closeOnEscape);
  closeOnEscapeRef.current = closeOnEscape;
  const titleId = useId();
  const descriptionId = useId();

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

    const timer = window.setTimeout(() => {
      const explicit = initialFocusRef?.current;
      if (explicit) {
        explicit.focus({ preventScroll: true });
        return;
      }
      const bodyTargets = focusableIn(bodyRef.current);
      if (bodyTargets.length) {
        bodyTargets[0].focus({ preventScroll: true });
        return;
      }
      const targets = focusableIn(panelRef.current);
      (targets[0] ?? panelRef.current)?.focus({ preventScroll: true });
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!closeOnEscapeRef.current || busyRef.current) return;
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = focusableIn(panel);
      if (!nodes.length) {
        event.preventDefault();
        panel.focus({ preventScroll: true });
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', handleKeyDown);
      body.style.overflow = previous.overflow;
      body.style.paddingRight = previous.paddingRight;
      body.style.position = previous.position;
      body.style.top = previous.top;
      body.style.width = previous.width;
      window.scrollTo(0, scrollY);
      restoreRef.current?.focus?.({ preventScroll: true });
      restoreRef.current = null;
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center sm:p-4">
      <div
        aria-hidden="true"
        data-testid={testId ? `${testId}-overlay` : undefined}
        onClick={() => {
          if (closeOnOverlay && !busy) onClose();
        }}
        className="absolute inset-0 bg-slate-950/40"
      />
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        data-testid={testId}
        className={`relative z-10 flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl outline-none sm:rounded-2xl ${SIZE_CLASS[size]}`}
      >
        <div className="flex items-start gap-3 border-b border-[var(--line)] px-4 py-3.5 sm:px-5">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-base font-extrabold text-[var(--ink)]">
              {title}
            </h2>
            {description && (
              <div id={descriptionId} className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
                {description}
              </div>
            )}
          </div>
          {!hideCloseButton && (
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              aria-label={closeLabel}
              data-testid={closeTestId ?? (testId ? `${testId}-close` : undefined)}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[var(--line)] text-[var(--muted)] hover:bg-[var(--subtle-bg)] disabled:opacity-40"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        <div
          ref={bodyRef}
          data-testid={bodyTestId ?? (testId ? `${testId}-body` : undefined)}
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 ${bodyClassName}`}
        >
          {children}
        </div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--line)] bg-[var(--subtle-bg)]/50 px-4 py-3 sm:px-5">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};
