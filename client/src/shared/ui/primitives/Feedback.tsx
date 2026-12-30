import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-12 text-center', className)}>
      <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-lg bg-surface-subtle text-ink-muted">
        {icon ?? <Info className="h-5 w-5" aria-hidden="true" />}
      </div>
      <strong className="text-sm font-semibold text-ink">{title}</strong>
      {description ? <p className="max-w-md text-[13px] leading-[1.6] text-ink-secondary">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-md bg-surface-subtle', className)} aria-hidden="true" />;
}

export type AlertTone = 'info' | 'warning' | 'danger' | 'success';

const alertToneClass: Record<AlertTone, string> = {
  info: 'border-[var(--status-info)]/30 bg-[var(--status-info-bg)] text-[var(--status-info)]',
  warning: 'border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  danger: 'border-[var(--status-danger)]/30 bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  success: 'border-[var(--status-success)]/30 bg-[var(--status-success-bg)] text-[var(--status-success)]',
};

const alertIcons: Record<AlertTone, ReactNode> = {
  info: <Info className="h-4 w-4 shrink-0" aria-hidden="true" />,
  warning: <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />,
  danger: <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />,
  success: <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />,
};

export interface AlertBannerProps {
  tone?: AlertTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function AlertBanner({ tone = 'info', title, children, action, className }: AlertBannerProps) {
  return (
    <div
      role="status"
      className={cn('flex items-start gap-2.5 rounded-md border px-3.5 py-2.5 text-[13px] leading-[1.6]', alertToneClass[tone], className)}
    >
      {alertIcons[tone]}
      <div className="min-w-0 flex-1">
        {title ? <strong className="font-semibold">{title}</strong> : null}
        {children ? <div className={cn(title && 'mt-0.5')}>{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
