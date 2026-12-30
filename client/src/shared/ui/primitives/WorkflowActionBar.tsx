import { Button } from './Button';
import { StickyActionBar } from './StickyActionBar';
import type { ButtonProps } from './Button';
import type { FloatingToolbarActionVariant, FloatingToolbarGroup } from '../FloatingToolbar';

const variantMap: Record<FloatingToolbarActionVariant, ButtonProps['variant']> = {
  primary: 'primary',
  secondary: 'secondary',
  ghost: 'ghost',
  danger: 'danger',
  warning: 'outline',
  success: 'primary',
};

interface WorkflowActionBarProps {
  groups: FloatingToolbarGroup[];
  status?: React.ReactNode;
  label?: string;
}

/** 替代悬浮拖拽的 FloatingToolbar：固定在工作区底部，避免遮挡正文。 */
export function WorkflowActionBar({ groups, status, label }: WorkflowActionBarProps) {
  const actions = groups.flatMap((group) => group.actions);
  return (
    <StickyActionBar
      status={status ?? <span aria-label={label}>{actions.find((a) => a.tooltip)?.tooltip ?? '流程操作'}</span>}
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
