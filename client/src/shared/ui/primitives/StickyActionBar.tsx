import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface StickyActionBarProps {
  status?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function StickyActionBar({ status, actions, className }: StickyActionBarProps) {
  return (
    <div
      className={cn(
        'sticky bottom-0 z-20 flex min-h-[52px] items-center justify-between gap-4 border-t border-line bg-surface/95 px-6 py-2 backdrop-blur',
        className,
      )}
    >
      <div className="min-w-0 text-[13px] text-ink-secondary">{status}</div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}
