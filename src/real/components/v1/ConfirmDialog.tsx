import React, { useId, useRef } from 'react';
import { AlertTriangle, LoaderCircle } from 'lucide-react';
import { ModalShell } from './ModalShell';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  tone?: 'default' | 'danger';
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  error?: string;
  initialFocus?: 'cancel' | 'confirm' | 'first-field';
  closeOnOverlay?: boolean;
  testId?: string;
}

/**
 * Shared confirmation dialog: focus trap, Esc/cancel, focus restore, body
 * scroll lock, `role=alert` error that keeps the dialog open, busy guard.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel,
  tone = 'default',
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  error,
  initialFocus,
  closeOnOverlay = false,
  testId = 'confirm-dialog',
}) => {
  const titleId = useId();
  const descriptionId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const resolved = initialFocus ?? (tone === 'danger' ? 'cancel' : 'confirm');
  const initialFocusRef =
    resolved === 'cancel' ? cancelRef : resolved === 'confirm' ? confirmRef : undefined;

  const cancel = () => {
    if (busy) return;
    onCancel();
  };

  return (
    <ModalShell
      open={open}
      onClose={cancel}
      labelledBy={titleId}
      describedBy={description ? descriptionId : undefined}
      testId={testId}
      closeOnOverlay={closeOnOverlay && !busy}
      initialFocusRef={initialFocusRef}
      panelClassName="relative z-10 max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl outline-none sm:max-w-lg sm:rounded-2xl"
    >
      <div className="flex items-start gap-3">
        {tone === 'danger' && (
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-rose-100 text-rose-700">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-base font-extrabold text-[var(--ink)]">
            {title}
          </h2>
          {description && (
            <div id={descriptionId} className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
              {description}
            </div>
          )}
        </div>
      </div>
      {children && <div className="mt-3 space-y-2.5">{children}</div>}
      {error && (
        <div
          role="alert"
          data-testid={`${testId}-error`}
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
        >
          {error}
        </div>
      )}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button
          ref={cancelRef}
          type="button"
          onClick={cancel}
          disabled={busy}
          data-testid={`${testId}-cancel`}
          className="min-h-[42px] rounded-[10px] border border-slate-300 bg-white px-4 text-xs font-bold text-[var(--ink)] hover:bg-slate-50 disabled:opacity-50"
        >
          {cancelLabel}
        </button>
        <button
          ref={confirmRef}
          type="button"
          onClick={() => {
            if (busy || confirmDisabled) return;
            void onConfirm();
          }}
          disabled={busy || confirmDisabled}
          aria-busy={busy || undefined}
          data-testid={`${testId}-confirm`}
          className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50 ${
            tone === 'danger'
              ? 'bg-rose-700 text-white hover:bg-rose-800'
              : 'fo-btn-primary'
          }`}
        >
          {busy && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {confirmLabel}
        </button>
      </div>
    </ModalShell>
  );
};
