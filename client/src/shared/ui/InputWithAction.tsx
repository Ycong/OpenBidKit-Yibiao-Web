import { useState } from 'react';
import type { InputHTMLAttributes, ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { cn } from '../lib/cn';

export interface InputWithActionProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> {
  actionLabel: ReactNode;
  onAction: () => void;
  actionDisabled?: boolean;
  actionTitle?: string;
  className?: string;
  inputClassName?: string;
}

function InputWithAction({
  actionLabel,
  onAction,
  actionDisabled = false,
  actionTitle,
  className = '',
  inputClassName = '',
  disabled,
  type,
  ...inputProps
}: InputWithActionProps) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const canRevealPassword = type === 'password';
  const inputType = canRevealPassword && passwordVisible ? 'text' : type;
  const revealLabel = passwordVisible ? '隐藏密码' : '显示密码';

  return (
    <div
      className={cn(
        'grid min-h-11 w-full overflow-hidden rounded-lg border border-brand bg-brand-subtle focus-within:border-brand focus-within:bg-surface focus-within:ring-4 focus-within:ring-brand-subtle',
        canRevealPassword ? 'grid-cols-[minmax(0,1fr)_44px_auto]' : 'grid-cols-[minmax(0,1fr)_auto]',
        className,
      )}
    >
      <input
        {...inputProps}
        data-input-with-action-input=""
        type={inputType}
        className={cn(
          'h-full min-h-10 w-full border-0 bg-transparent px-3.5 text-sm text-ink outline-none placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-60',
          inputClassName,
        )}
        disabled={disabled}
      />
      {canRevealPassword && (
        <button
          type="button"
          className="flex min-h-10 w-11 items-center justify-center border-l border-brand bg-surface-subtle text-ink-secondary transition-colors hover:bg-brand-subtle hover:text-brand disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => setPasswordVisible((visible) => !visible)}
          disabled={disabled}
          title={revealLabel}
          aria-label={revealLabel}
          aria-pressed={passwordVisible}
        >
          {passwordVisible
            ? <EyeOff className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />
            : <Eye className="h-[18px] w-[18px]" strokeWidth={1.8} aria-hidden="true" />}
        </button>
      )}
      <button
        type="button"
        className="min-h-10 whitespace-nowrap border-l border-brand bg-surface-subtle px-4.5 text-[13px] font-bold text-brand transition-colors hover:bg-brand-subtle disabled:cursor-not-allowed disabled:opacity-50"
        onClick={onAction}
        disabled={actionDisabled}
        title={actionTitle}
      >
        {actionLabel}
      </button>
    </div>
  );
}

export default InputWithAction;
