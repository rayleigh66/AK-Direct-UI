import React from 'react';

export interface FormFieldProps {
  id: string;
  label: React.ReactNode;
  required?: boolean;
  hint?: React.ReactNode;
  error?: string;
  children: React.ReactNode;
  className?: string;
}

/**
 * Accessible form field wrapper: label, required marker, hint, and an error
 * message wired through aria-describedby on the child input (when the child
 * accepts it) by the caller. The wrapper itself renders the error as an alert.
 */
export const FormField: React.FC<FormFieldProps> = ({
  id,
  label,
  required = false,
  hint,
  error,
  children,
  className = '',
}) => (
  <div className={`space-y-1.5 ${className}`} data-field={id}>
    <label htmlFor={id} className="block text-xs font-semibold text-[var(--ink)]">
      {label}
      {required && (
        <span className="ml-1 text-rose-600" aria-hidden="true">
          *
        </span>
      )}
    </label>
    {children}
    {hint && (
      <div id={`${id}-hint`} className="text-[11px] leading-relaxed text-[var(--muted)]">
        {hint}
      </div>
    )}
    {error && (
      <div id={`${id}-error`} role="alert" className="text-[11px] font-semibold text-rose-700">
        {error}
      </div>
    )}
  </div>
);

export interface FormErrorSummaryProps {
  errors: Array<{ fieldId: string; message: string }>;
  title: string;
  onFocus: (fieldId: string) => void;
  testId?: string;
}

export const FormErrorSummary: React.FC<FormErrorSummaryProps> = ({
  errors,
  title,
  onFocus,
  testId,
}) => {
  if (!errors.length) return null;
  return (
    <div
      role="alert"
      data-testid={testId}
      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900"
    >
      <div className="font-bold">{title}</div>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {errors.map(error => (
          <li key={error.fieldId}>
            <button
              type="button"
              onClick={() => onFocus(error.fieldId)}
              className="text-left underline underline-offset-2 hover:text-rose-700"
            >
              {error.message}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
