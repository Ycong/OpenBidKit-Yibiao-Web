// 新建自定义提示词弹窗：runnerKey + itemKey + label + 正文 + 元数据。
// 创建后列表刷新，可再进编辑弹窗细调。itemKey 须字母开头、仅字母数字下划线，且不与内置项冲突（后端校验）。
import { useState } from 'react';
import { useCreatePrompt, type PromptOutput, type PromptRunnerKey } from '../api/prompts';
import { useToast } from '../../../shared/ui';
import {
  Button,
  DialogClose,
  DialogContent,
  Field,
  Input,
  Select,
  Textarea,
} from '../../../shared/ui/primitives';

interface CreatePromptDialogProps {
  open: boolean;
  defaultRunnerKey: PromptRunnerKey;
  onClose: () => void;
}

const RUNNER_OPTIONS: { value: PromptRunnerKey; label: string }[] = [
  { value: 'bid-analysis', label: '招标解析' },
  { value: 'rejection-check', label: '废标检查' },
  { value: 'mirror-procurement', label: '镜像采购需求' },
];

function CreatePromptDialog({ open, defaultRunnerKey, onClose }: CreatePromptDialogProps) {
  const { showToast } = useToast();
  const createMut = useCreatePrompt();
  const [runnerKey, setRunnerKey] = useState<PromptRunnerKey>(defaultRunnerKey);
  const [itemKey, setItemKey] = useState('');
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [output, setOutput] = useState<PromptOutput>('markdown');
  const [required, setRequired] = useState(false);
  const [promptText, setPromptText] = useState('');

  // 每次打开重置为默认。
  const handleOpenChange = (o: boolean) => {
    if (o) {
      setRunnerKey(defaultRunnerKey);
      setItemKey('');
      setLabel('');
      setDescription('');
      setOutput('markdown');
      setRequired(false);
      setPromptText('');
    } else {
      onClose();
    }
  };

  const valid = itemKey.trim() && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(itemKey.trim()) && label.trim() && promptText.trim();

  const handleSubmit = async () => {
    if (!valid) {
      showToast('itemKey 须字母开头（仅字母数字下划线），且标签/正文不能为空', 'error');
      return;
    }
    try {
      await createMut.mutateAsync({
        runnerKey,
        itemKey: itemKey.trim(),
        label: label.trim(),
        description: description.trim(),
        output,
        required,
        promptText,
      });
      showToast('已创建', 'success');
      handleOpenChange(false);
    } catch (err) {
      const anyErr = err as { response?: { data?: { error?: string } } };
      showToast(`创建失败：${anyErr.response?.data?.error || (err instanceof Error ? err.message : String(err))}`, 'error');
    }
  };

  const busy = createMut.isPending;

  return (
    <DialogContent
      open={open}
      onOpenChange={handleOpenChange}
      title="新建自定义提示词"
      description={<span className="sr-only">新建一个自定义提示词项。</span>}
      size="lg"
      className="max-w-[820px]"
      footer={(
        <>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>取消</Button>
          </DialogClose>
          <Button loading={busy} onClick={() => void handleSubmit()} disabled={busy || !valid}>
            {busy ? '创建中…' : '创建'}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="所属模块" htmlFor="prompt-create-runner">
            <Select
              id="prompt-create-runner"
              value={runnerKey}
              onChange={(e) => setRunnerKey(e.target.value as PromptRunnerKey)}
            >
              {RUNNER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label="itemKey（字母开头，唯一）" htmlFor="prompt-create-item-key">
            <Input
              id="prompt-create-item-key"
              type="text"
              value={itemKey}
              onChange={(e) => setItemKey(e.target.value)}
              placeholder="如 myCustomItem"
            />
          </Field>
        </div>
        <Field label="标签" htmlFor="prompt-create-label">
          <Input id="prompt-create-label" type="text" value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <Field label="说明" htmlFor="prompt-create-description">
          <Input
            id="prompt-create-description"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="输出格式" htmlFor="prompt-create-output">
            <Select
              id="prompt-create-output"
              value={output}
              onChange={(e) => setOutput(e.target.value as PromptOutput)}
            >
              <option value="markdown">Markdown</option>
              <option value="json">JSON</option>
            </Select>
          </Field>
          <label className="flex h-10 items-center gap-2 text-[13px] font-semibold text-ink-secondary">
            <input
              type="checkbox"
              className="h-4 w-4 cursor-pointer accent-brand"
              checked={required}
              onChange={(e) => setRequired(e.target.checked)}
            />
            必填项
          </label>
        </div>
        <Field label="提示词正文" htmlFor="prompt-create-text">
          <Textarea
            id="prompt-create-text"
            className="min-h-[320px] resize-y font-mono text-[12.5px] leading-[1.6]"
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            rows={14}
            spellCheck={false}
          />
        </Field>
      </div>
    </DialogContent>
  );
}

export default CreatePromptDialog;
