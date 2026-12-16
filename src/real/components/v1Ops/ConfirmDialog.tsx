import React, { useEffect, useRef } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { InlineAlert } from './states';
import { Modal } from './Modal';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  /** Extra content: impact lists, reason inputs, acknowledgement checkboxes. */
  children?: React.ReactNode;
  /** Write the outcome in the label, e.g. "Confirm cancel 3 pending orders". */
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  /** In-dialog error (role=alert); the dialog stays open. */
  error?: string;
  /** Which control gets initial focus. Defaults to cancel for danger, else confirm. */
  initialFocus?: 'cancel' | 'confirm' | 'first-field';
  closeOnOverlay?: boolean;
  testId?: string;
  busyLabel?: string;
}

/**
 * Shared V1 confirmation dialog with explicit consequences, in-dialog errors,
 * busy state, focus management and destructive-tone handling.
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
  testId = 'v1ops-confirm',
  busyLabel,
}) => {
  const { t } = useInternalLanguage();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const focusMode = initialFocus ?? (tone === 'danger' ? 'cancel' : 'first-field');

  useEffect(() => {
    if (!open || focusMode !== 'first-field') return;
    // Modal focuses the first body field automatically; nothing else to do.
  }, [open, focusMode]);

  const initialFocusRef =
    focusMode === 'cancel' ? cancelRef : focusMode === 'confirm' ? confirmRef : undefined;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onCancel();
      }}
      title={title}
      description={description}
      size="sm"
      role="alertdialog"
      busy={busy}
      closeOnEscape={!busy}
      closeOnOverlay={closeOnOverlay && !busy}
      initialFocusRef={initialFocusRef}
      testId={testId}
      hideCloseButton
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            data-testid={`${testId}-cancel`}
            className="fo-btn min-h-[42px] disabled:opacity-50"
          >
            {cancelLabel ?? t('Cancel', '取消')}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => void onConfirm()}
            disabled={busy || confirmDisabled}
            data-testid={`${testId}-confirm`}
            className={`fo-btn min-h-[42px] inline-flex items-center gap-1.5 disabled:opacity-50 ${
              tone === 'danger'
                ? '!border-rose-700 !bg-rose-700 !text-white hover:!bg-rose-800'
                : 'fo-btn-primary'
            }`}
          >
            {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {busy ? busyLabel ?? confirmLabel : confirmLabel}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {tone === 'danger' && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {t(
                'Review the consequences before confirming. This action is recorded in the audit log.',
                '请确认后果后再继续。此操作将记录到审计日志。'
              )}
            </span>
          </div>
        )}
        {children}
        {error && (
          <InlineAlert tone="danger" live="assertive" testId={`${testId}-error`}>
            {error}
          </InlineAlert>
        )}
      </div>
    </Modal>
  );
};
