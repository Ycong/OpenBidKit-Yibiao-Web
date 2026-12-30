// 第5点：普通用户存在未完成的项目时，禁止新建。本弹窗在用户点「新建项目」且命中未完成项目、
// 或后端 POST /projects 返回 409 时弹出。三动作：继续该项目（切回并进入流程）/ 删除该项目 / 取消。
// 管理员豁免（不在调用方触发）。删除即对该冲突项目执行 deleteProject。
import { Button, DialogContent } from '../shared/ui/primitives';
import type { Project } from '../shared/api/projects';

interface BlockCreateProjectDialogProps {
  open: boolean;
  conflictingProject: Project | null;
  busy?: boolean;
  onContinue: () => void;
  onDelete: () => void;
  onCancel: () => void;
}

function BlockCreateProjectDialog({ open, conflictingProject, busy, onContinue, onDelete, onCancel }: BlockCreateProjectDialogProps) {
  return (
    <DialogContent
      open={open}
      onOpenChange={(next) => { if (!next && !busy) onCancel(); }}
      title="存在未完成的项目"
      description={`你有未完成的项目「${conflictingProject?.name ?? ''}」（编号 ${conflictingProject?.projectCode ?? ''}），需要先完成或删除后才能新建项目。`}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
          <Button variant="danger" loading={busy} onClick={onDelete}>删除该项目</Button>
          <Button disabled={busy} onClick={onContinue}>继续该项目</Button>
        </>
      )}
    />
  );
}

export default BlockCreateProjectDialog;
