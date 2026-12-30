import { forwardRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

const controlBase =
  'w-full rounded-md border border-line-strong bg-control text-[13px] text-ink placeholder:text-ink-muted transition-colors focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50';

export interface FieldProps {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}

export function Field({ label, hint, error, required, htmlFor, className, children }: FieldProps) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      {label ? (
        <label htmlFor={htmlFor} className="text-xs font-medium text-ink-secondary">
          {label}
          {required ? <span className="ml-0.5 text-[var(--status-danger)]">*</span> : null}
        </label>
      ) : null}
      {children}
      {error ? (
        <span className="text-xs text-[var(--status-danger)]" role="alert">{error}</span>
      ) : hint ? (
        <span className="text-xs text-ink-muted">{hint}</span>
      ) : null}
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  error?: boolean;
  compact?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, error, compact, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cn(
        controlBase,
        compact ? 'h-8 px-2.5' : 'h-9 px-3',
        error && 'border-[var(--status-danger)] focus-visible:border-[var(--status-danger)]',
        className,
      )}
      aria-invalid={error || undefined}
      {...props}
    />
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  error?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, error, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      className={cn(
        controlBase,
        'min-h-[84px] px-3 py-2 leading-[1.6]',
        error && 'border-[var(--status-danger)] focus-visible:border-[var(--status-danger)]',
        className,
      )}
      aria-invalid={error || undefined}
      {...props}
    />
  );
});

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  error?: boolean;
  compact?: boolean;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className, error, compact, ...props },
  ref,
) {
  return (
    <select
      ref={ref}
      className={cn(
        controlBase,
        compact ? 'h-8 pl-2.5 pr-8' : 'h-9 pl-3 pr-9',
        error && 'border-[var(--status-danger)] focus-visible:border-[var(--status-danger)]',
        className,
      )}
      aria-invalid={error || undefined}
      {...props}
    />
  );
});
