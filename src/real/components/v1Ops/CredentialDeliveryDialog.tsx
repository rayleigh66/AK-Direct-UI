import React, { useEffect, useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import { useInternalLanguage } from '../../internalLanguage';
import { InlineAlert } from './states';
import { Modal } from './Modal';

export interface CredentialDeliveryDialogProps {
  open: boolean;
  title?: string;
  description?: React.ReactNode;
  /** Account username delivered together with the one-time password. */
  username?: string | null;
  /** One-time plaintext password; never stored by the UI after closing. */
  password: string;
  onClose: () => void;
  testId?: string;
}

/**
 * One-time credential delivery (P10): temporary passwords for new employees
 * and approved customer accounts are shown exactly once. The dialog requires
 * the operator to confirm the credential was saved before closing and never
 * persists the value (no storage, no logs, no re-open).
 */
export const CredentialDeliveryDialog: React.FC<CredentialDeliveryDialogProps> = ({
  open,
  title,
  description,
  username,
  password,
  onClose,
  testId = 'credential-dialog',
}) => {
  const { t } = useInternalLanguage();
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setSaved(false);
      setCopied(false);
    }
  }, [open, password]);

  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(username ? `${username}\n${password}` : password);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      /* clipboard is optional; the credential stays visible until acknowledged */
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (saved) onClose();
      }}
      title={title ?? t('One-time credential', '一次性临时密码')}
      description={
        description ??
        t(
          'This temporary password is shown only once and is not stored in the browser. Deliver it through a secure channel; it cannot be viewed again.',
          '临时密码仅显示一次，不会保存在浏览器中。请通过安全渠道交付；关闭后无法再次查看。'
        )
      }
      size="sm"
      busy={!saved}
      closeOnEscape={saved}
      closeOnOverlay={false}
      testId={testId}
      hideCloseButton
      footer={
        <button
          type="button"
          onClick={onClose}
          disabled={!saved}
          data-testid="credential-close"
          className="fo-btn fo-btn-primary min-h-[42px] disabled:opacity-40"
        >
          {t('Close', '关闭')}
        </button>
      }
    >
      <div className="space-y-3">
        <InlineAlert tone="warning" testId="credential-warning">
          {t(
            'Store this credential securely now. After closing this dialog it cannot be shown again; if lost, reset the credential through the controlled flow.',
            '请立即安全保存此凭据。关闭后将无法再次查看；如遗失，请通过受控流程重置。'
          )}
        </InlineAlert>
        {username && (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
            <div className="text-[11px] font-semibold text-[var(--muted)]">{t('Username', '用户名')}</div>
            <code
              data-testid="credential-username"
              className="mt-0.5 block break-all font-mono text-sm font-semibold text-[var(--ink)]"
            >
              {username}
            </code>
          </div>
        )}
        <div className="rounded-xl border border-[var(--line)] bg-[var(--subtle-bg)] p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--muted)]">
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Temporary password', '临时密码')}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <code
              data-testid="credential-password"
              className="min-w-0 flex-1 break-all rounded-lg bg-white px-2.5 py-2 font-mono text-sm font-semibold tracking-wide text-[var(--ink)]"
            >
              {password}
            </code>
            <button
              type="button"
              onClick={() => void copy()}
              data-testid="credential-copy"
              className="fo-btn inline-flex min-h-[40px] items-center gap-1.5"
            >
              {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
              {copied ? t('Copied', '已复制') : t('Copy', '复制')}
            </button>
          </div>
        </div>
        <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--line)] p-3 text-xs font-semibold text-[var(--ink-soft)]">
          <input
            type="checkbox"
            checked={saved}
            onChange={event => setSaved(event.target.checked)}
            data-testid="credential-saved"
            className="mt-0.5 h-4 w-4 accent-[#ff681e]"
          />
          {t(
            'I have saved this credential and will deliver it securely',
            '我已保存此凭据，并将通过安全渠道交付'
          )}
        </label>
      </div>
    </Modal>
  );
};
