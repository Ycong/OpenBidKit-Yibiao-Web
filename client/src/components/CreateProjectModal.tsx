// 共享新建项目弹窗：仪表盘、侧栏项目切换器等多入口复用。
import { useState } from 'react';
import { Button, DialogContent, Field, Input, Textarea } from '../shared/ui/primitives';

interface CreateProjectModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (name: string, description: string) => Promise<void>;
  onError: (msg: string) => void;
}

function CreateProjectModal({ open, onOpenChange, onCreate, onError }: CreateProjectModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const n = name.trim();
    if (!n) {
      onError('项目名称必填');
      return;
    }
    setBusy(true);
    try {
      await onCreate(n, description.trim());
    } catch (err) {
      onError(`创建失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (next) { setName(''); setDescription(''); }
      }}
      title="新建项目"
      description="填写项目名称与可选描述以创建新项目。"
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
          <Button loading={busy} onClick={() => void submit()}>创建</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        <Field label="项目名称" required htmlFor="create-project-name">
          <Input
            id="create-project-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            placeholder="例如：XX项目技术方案"
          />
        </Field>
        <Field label="项目描述（可选）" htmlFor="create-project-desc">
          <Textarea
            id="create-project-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="简要描述项目背景"
          />
        </Field>
      </div>
    </DialogContent>
  );
}

export default CreateProjectModal;
