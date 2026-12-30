// 通用确认对话框：委托企业级原语 ConfirmDialog，保持既有 props 契约。
import { ConfirmDialog as PrimitiveConfirmDialog } from '../shared/ui/primitives';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
}

function ConfirmDialog({ busy, ...props }: ConfirmDialogProps) {
  return <PrimitiveConfirmDialog {...props} busy={busy} />;
}

export default ConfirmDialog;
