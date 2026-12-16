import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  /** id of the element that names the dialog (heading). */
  labelledBy?: string;
  describedBy?: string;
  /** Fallback accessible name when no title element is rendered. */
  ariaLabel?: string;
  testId?: string;
  overlayTestId?: string;
  /** Defaults to false for destructive actions; explicit true for light dialogs. */
  closeOnOverlay?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  panelClassName?: string;
  children: React.ReactNode;
}

/**
 * Accessible modal primitive shared by V1 dialogs: portal, focus trap, Esc,
 * optional overlay close, body scroll lock, focus restore, reduced-motion safe.
 */
export const ModalShell: React.FC<ModalShellProps> = ({
  open,
  onClose,
  labelledBy,
  describedBy,
  ariaLabel,
  testId,
  overlayTestId,
  closeOnOverlay = false,
  initialFocusRef,
  panelClassName,
  children,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    if (!wasOpen.current) {
      restoreRef.current = document.activeElement as HTMLElement | null;
    }
    wasOpen.current = true;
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
      const target = initialFocusRef?.current;
      if (target) {
        target.focus({ preventScroll: true });
        return;
      }
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        element => element.offsetParent !== null
      );
      (nodes[0] ?? panel).focus({ preventScroll: true });
    }, 20);

    return () => {
      window.clearTimeout(timer);
      body.style.overflow = previous.overflow;
      body.style.paddingRight = previous.paddingRight;
      body.style.position = previous.position;
      body.style.top = previous.top;
      body.style.width = previous.width;
      if (wasOpen.current) window.scrollTo(0, scrollY);
      wasOpen.current = false;
      restoreRef.current?.focus?.({ preventScroll: true });
      restoreRef.current = null;
    };
  }, [open, initialFocusRef]);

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

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end justify-center p-0 sm:items-center sm:p-6">
      <div
        aria-hidden="true"
        data-testid={overlayTestId ?? (testId ? `${testId}-overlay` : undefined)}
        onClick={closeOnOverlay ? onClose : undefined}
        className={`absolute inset-0 bg-slate-950/45 ${closeOnOverlay ? 'cursor-pointer' : ''}`}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-label={labelledBy ? undefined : ariaLabel}
        tabIndex={-1}
        data-testid={testId}
        className={
          panelClassName ??
          'relative z-10 max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-lg sm:rounded-2xl'
        }
      >
        {children}
      </div>
    </div>,
    document.body
  );
};
