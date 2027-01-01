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
        'sticky bottom-0 z-20 flex min-h-[52px] flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line bg-surface/95 px-4 py-2 backdrop-blur sm:px-6',
        className,
      )}
    >
      <div className="min-w-0 text-[13px] text-ink-secondary">{status}</div>
      {actions ? <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
