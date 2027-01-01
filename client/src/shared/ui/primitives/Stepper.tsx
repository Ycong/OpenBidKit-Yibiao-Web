import { useEffect, useRef } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { cn } from '../../lib/cn';
import { scrollActiveItemIntoView } from './scrollActiveItem';

export type StepStatus = 'completed' | 'current' | 'running' | 'locked';

export interface StepItem {
  id: string;
  label: string;
  status?: StepStatus;
}

export interface StepperProps {
  steps: StepItem[];
  activeId: string;
  onSelect?: (id: string) => void;
  className?: string;
  ariaLabel?: string;
}

export function Stepper({ steps, activeId, onSelect, className, ariaLabel = '流程步骤' }: StepperProps) {
  const navRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (navRef.current) scrollActiveItemIntoView(navRef.current, '[aria-current="step"]');
  }, [activeId, steps.length]);

  return (
    <nav ref={navRef} aria-label={ariaLabel} className={cn('flex items-center gap-1 overflow-x-auto border-b border-line bg-surface px-4', className)}>
      {steps.map((step, index) => {
        const status: StepStatus = step.status ?? (step.id === activeId ? 'current' : 'locked');
        const isActive = step.id === activeId;
        // 锁定仅表示尚未完成，不作为导航禁用条件：用户可随时回看或切换工作流步骤。
        const clickable = Boolean(onSelect);
        return (
          <div key={step.id} className="flex shrink-0 items-center">
            {index > 0 ? <span className="mx-2 h-px w-5 bg-line" aria-hidden="true" /> : null}
            <button
              type="button"
              disabled={!clickable}
              aria-current={isActive ? 'step' : undefined}
              onClick={() => clickable && onSelect?.(step.id)}
              className={cn(
                'flex h-10 items-center gap-2 rounded-md px-2.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                isActive && 'text-brand',
                !isActive && status === 'completed' && 'text-ink-secondary hover:bg-surface-subtle hover:text-ink',
                !isActive && status === 'running' && 'text-[var(--status-info)] hover:bg-surface-subtle',
                !isActive && status === 'locked' && 'cursor-not-allowed text-ink-muted',
              )}
            >
              <span
                className={cn(
                  'flex h-5 w-5 items-center justify-center rounded-full border text-[11px] font-semibold tabular-nums',
                  isActive && 'border-brand bg-brand text-brand-fg',
                  status === 'completed' && 'border-[var(--status-success)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
                  status === 'running' && 'border-[var(--status-info)] bg-[var(--status-info-bg)] text-[var(--status-info)]',
                  status === 'locked' && 'border-line text-ink-muted',
                )}
                aria-hidden="true"
              >
                {status === 'completed' ? <Check className="h-3 w-3" /> : status === 'running' ? <Loader2 className="h-3 w-3 animate-spin" /> : index + 1}
              </span>
              {step.label}
            </button>
          </div>
        );
      })}
    </nav>
  );
}
