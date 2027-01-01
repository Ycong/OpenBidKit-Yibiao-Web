import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { scrollActiveItemIntoView } from './scrollActiveItem';

export interface TabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  count?: number;
  disabled?: boolean;
}

export interface TabsProps<T extends string = string> {
  items: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  variant?: 'underline' | 'segmented';
  /** segmented 变体下等分铺满容器（用于登录/注册等主切换） */
  fullWidth?: boolean;
  className?: string;
  ariaLabel?: string;
}

export function Tabs<T extends string = string>({
  items,
  value,
  onChange,
  variant = 'underline',
  fullWidth = false,
  className,
  ariaLabel,
}: TabsProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (listRef.current) scrollActiveItemIntoView(listRef.current, '[role="tab"][aria-selected="true"]');
  }, [value, items.length]);

  if (variant === 'segmented') {
    return (
      <div
        ref={listRef}
        role="tablist"
        aria-label={ariaLabel}
        className={cn(
          'inline-flex items-center gap-1 rounded-lg border border-line bg-surface-subtle p-1',
          fullWidth && 'flex w-full',
          className,
        )}
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={value === item.id}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            className={cn(
              'rounded-md border text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50',
              fullWidth ? 'h-9 flex-1' : 'h-7 px-3',
              value === item.id
                ? 'border-line bg-surface text-ink shadow-[0_1px_2px_rgba(15,23,42,0.06)]'
                : 'border-transparent text-ink-secondary hover:text-ink',
            )}
          >
            {item.label}
            {item.count != null ? <span className="ml-1.5 text-xs tabular-nums text-ink-muted">{item.count}</span> : null}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      className={cn('flex items-center gap-5 border-b border-line', className)}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={value === item.id}
          disabled={item.disabled}
          onClick={() => onChange(item.id)}
          className={cn(
            'relative -mb-px border-b-2 pb-2.5 pt-1 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50',
            value === item.id
              ? 'border-brand text-brand'
              : 'border-transparent text-ink-secondary hover:text-ink',
          )}
        >
          {item.label}
          {item.count != null ? <span className="ml-1.5 text-xs tabular-nums text-ink-muted">{item.count}</span> : null}
        </button>
      ))}
    </div>
  );
}
