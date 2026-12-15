import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ClipboardPaste, LoaderCircle, Upload } from 'lucide-react';

export type FileRejectReason = 'type' | 'size' | 'count' | 'empty';

export interface FileRejection {
  file: File;
  reason: FileRejectReason;
}

export interface FileDropZoneProps {
  /** Visible button label, e.g. “Choose images”. */
  label: string;
  /** HTML accept string, e.g. "image/jpeg,image/png,image/webp" or ".csv,.xlsx". */
  accept: string;
  multiple?: boolean;
  maxSizeBytes?: number;
  maxCount?: number;
  helperText?: React.ReactNode;
  disabled?: boolean;
  busy?: boolean;
  invalid?: boolean;
  describedBy?: string;
  onFiles: (files: File[]) => void;
  onRejected?: (rejections: FileRejection[]) => void;
  dropLabel: string;
  pasteEnabled?: boolean;
  pasteHint?: React.ReactNode;
  testId?: string;
  inputTestId?: string;
  compact?: boolean;
  children?: React.ReactNode;
}

function matchesAccept(file: File, accept: string): boolean {
  const tokens = accept
    .split(',')
    .map(token => token.trim().toLowerCase())
    .filter(Boolean);
  if (!tokens.length) return true;
  const name = file.name.toLowerCase();
  const type = (file.type || '').toLowerCase();
  return tokens.some(token => {
    if (token.startsWith('.')) return name.endsWith(token);
    if (token.endsWith('/*')) return type.startsWith(token.slice(0, -1));
    return type === token;
  });
}

/** Client-side pre-validation (server remains authoritative). */
export function validateSelectedFiles(
  files: File[],
  options: { accept: string; maxSizeBytes?: number; maxCount?: number; multiple?: boolean }
): { accepted: File[]; rejected: FileRejection[] } {
  const accepted: File[] = [];
  const rejected: FileRejection[] = [];
  const list = options.multiple === false ? files.slice(0, 1) : files;
  for (const file of list) {
    if (!file || file.size === 0) {
      rejected.push({ file, reason: 'empty' });
      continue;
    }
    if (!matchesAccept(file, options.accept)) {
      rejected.push({ file, reason: 'type' });
      continue;
    }
    if (options.maxSizeBytes && file.size > options.maxSizeBytes) {
      rejected.push({ file, reason: 'size' });
      continue;
    }
    accepted.push(file);
  }
  if (options.maxCount && accepted.length > options.maxCount) {
    for (const file of accepted.slice(options.maxCount)) {
      rejected.push({ file, reason: 'count' });
    }
    return { accepted: accepted.slice(0, options.maxCount), rejected };
  }
  return { accepted, rejected };
}

/**
 * Keyboard-accessible upload/drop/paste area. A visible button triggers the
 * hidden file input; drag & drop and clipboard paste are progressive
 * enhancements (desktop). Validation errors are surfaced through `onRejected`.
 */
export const FileDropZone: React.FC<FileDropZoneProps> = ({
  label,
  accept,
  multiple = true,
  maxSizeBytes,
  maxCount,
  helperText,
  disabled = false,
  busy = false,
  invalid = false,
  describedBy,
  onFiles,
  onRejected,
  dropLabel,
  pasteEnabled = false,
  pasteHint,
  testId = 'file-dropzone',
  inputTestId,
  compact = false,
  children,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const hintId = useId();

  const handleFiles = useCallback(
    (raw: File[] | FileList | null) => {
      if (disabled || busy) return;
      const files = Array.from(raw ?? []);
      if (!files.length) return;
      const { accepted, rejected } = validateSelectedFiles(files, {
        accept,
        maxSizeBytes,
        maxCount,
        multiple,
      });
      if (rejected.length) onRejected?.(rejected);
      if (accepted.length) onFiles(accepted);
    },
    [accept, busy, disabled, maxCount, maxSizeBytes, multiple, onFiles, onRejected]
  );

  useEffect(() => {
    if (!pasteEnabled || disabled || busy) return;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      const items = Array.from(event.clipboardData?.items ?? []);
      const files: File[] = [];
      for (const item of items) {
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (!file) continue;
        if (file.type.startsWith('image/')) files.push(file);
      }
      if (files.length) {
        event.preventDefault();
        handleFiles(files);
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [busy, disabled, handleFiles, pasteEnabled]);

  return (
    <div
      data-testid={testId}
      onDragEnter={event => {
        if (disabled || busy) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragOver={event => {
        if (disabled || busy) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={event => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={event => {
        event.preventDefault();
        setDragging(false);
        handleFiles(event.dataTransfer?.files ?? null);
      }}
      className={`rounded-2xl border-2 border-dashed transition-colors ${
        compact ? 'p-3' : 'p-4'
      } ${dragging ? 'border-[var(--orange)] bg-[var(--orange-pale)]' : 'border-[var(--line-strong)] bg-[#fcfcfb]'} ${
        invalid ? 'border-rose-300 bg-rose-50/60' : ''
      } ${disabled ? 'opacity-60' : ''}`}
      aria-describedby={describedBy ?? hintId}
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled || busy}
          data-testid={`${testId}-button`}
          className="fo-btn-primary inline-flex min-h-[42px] items-center gap-1.5 rounded-[10px] px-4 text-xs font-bold disabled:opacity-50"
        >
          {busy ? (
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Upload className="h-4 w-4" aria-hidden="true" />
          )}
          {label}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple={multiple}
          disabled={disabled || busy}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          data-testid={inputTestId ?? `${testId}-input`}
          onChange={event => {
            handleFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <span className="text-[11px] text-[var(--muted)]">{dropLabel}</span>
        {pasteEnabled && (
          <span className="inline-flex items-center gap-1 text-[10px] text-[var(--muted)]">
            <ClipboardPaste className="h-3 w-3" aria-hidden="true" />
            {pasteHint ?? 'Ctrl/⌘+V paste'}
          </span>
        )}
      </div>
      {(helperText || (pasteEnabled && pasteHint)) && (
        <div id={hintId} className="mt-1.5 text-[10px] leading-relaxed text-[var(--muted)]">
          {helperText}
        </div>
      )}
      {children}
    </div>
  );
};
