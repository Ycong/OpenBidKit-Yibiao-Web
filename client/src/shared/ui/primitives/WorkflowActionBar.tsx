import type { ReactNode } from 'react';
import { Button } from './Button';
import { StickyActionBar } from './StickyActionBar';
import type { ButtonProps } from './Button';

export type WorkflowActionVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'warning' | 'success';

export interface WorkflowAction {
  id: string;
  label: string;
  icon?: ReactNode;
  tooltip?: string;
  disabled?: boolean;
  variant?: WorkflowActionVariant;
  onClick: () => void;
}

export interface WorkflowActionGroup {
  id: string;
  actions: WorkflowAction[];
}

const variantMap: Record<WorkflowActionVariant, ButtonProps['variant']> = {
  primary: 'primary',
  secondary: 'secondary',
  ghost: 'ghost',
  danger: 'danger',
  warning: 'outline',
  success: 'primary',
};

interface WorkflowActionBarProps {
  groups: WorkflowActionGroup[];
  status?: ReactNode;
  label?: string;
}

/** 替代悬浮拖拽的 FloatingToolbar：固定在工作区底部，避免遮挡正文。 */
export function WorkflowActionBar({ groups, status, label }: WorkflowActionBarProps) {
  const actions = groups.flatMap((group) => group.actions);
  return (
    <StickyActionBar
      status={status ?? (actions.find((a) => a.tooltip)?.tooltip ? <span aria-label={label}>{actions.find((a) => a.tooltip)?.tooltip}</span> : null)}
      actions={actions.map((action) => (
        <Button
          key={action.id}
          variant={variantMap[action.variant ?? 'secondary']}
          size="sm"
          disabled={action.disabled}
          title={action.tooltip}
          onClick={action.onClick}
        >
          {action.icon}
          {action.label}
        </Button>
      ))}
    />
  );
}
