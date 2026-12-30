import type { ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium leading-[18px] whitespace-nowrap tabular-nums',
  {
    variants: {
      tone: {
        neutral: 'bg-surface-subtle text-ink-secondary border border-line',
        brand: 'bg-brand-subtle text-brand border border-brand/20',
        success: 'bg-[var(--status-success-bg)] text-[var(--status-success)] border border-[var(--status-success)]/20',
        warning: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)] border border-[var(--status-warning)]/20',
        danger: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)] border border-[var(--status-danger)]/20',
        info: 'bg-[var(--status-info-bg)] text-[var(--status-info)] border border-[var(--status-info)]/20',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export interface BadgeProps extends VariantProps<typeof badgeVariants> {
  children: ReactNode;
  className?: string;
  dot?: boolean;
  pulse?: boolean;
}

export function Badge({ tone, children, className, dot, pulse }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone }), className)}>
      {dot ? (
        <span
          className={cn('h-1.5 w-1.5 rounded-full bg-current', pulse && 'animate-pulse')}
          aria-hidden="true"
        />
      ) : null}
      {children}
    </span>
  );
}

export type StatusTagProps = BadgeProps;
export const StatusTag = Badge;
