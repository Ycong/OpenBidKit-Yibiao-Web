import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface PageHeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({ title, subtitle, actions, className }: PageHeaderProps) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4', className)}>
      <div className="min-w-0">
        <h1 className="text-xl font-semibold leading-[28px] tracking-tight text-ink tabular-nums">{title}</h1>
        {subtitle ? <p className="mt-1 text-[13px] leading-[1.6] text-ink-secondary">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
