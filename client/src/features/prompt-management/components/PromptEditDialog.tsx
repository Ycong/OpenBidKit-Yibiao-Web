// 提示词编辑弹窗：按 item 类型差异化字段（system 仅 label+promptText；builtin 全字段+恢复默认；custom 全字段+删除）。
import { useEffect, useState } from 'react';
import {
  usePromptDetail,
  useUpdatePrompt,
  useDeletePrompt,
  useResetPrompt,
  type PromptOutput,
} from '../api/prompts';
import { useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import {
  Badge,
  Button,
  DialogClose,
  DialogContent,
  Field,
  Input,
  Select,
  Textarea,
} from '../../../shared/ui/primitives';
import { textAction, textActionDanger } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';

interface PromptEditDialogProps {
  promptId: string | null;
  onClose: () => void;
}

const OUTPUT_OPTIONS: { value: PromptOutput; label: string }[] = [
  { value: 'markdown', label: 'Markdown' },
  { value: 'json', label: 'JSON' },
];

function PromptEditDialog({ promptId, onClose }: PromptEditDialogProps) {
  const { showToast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const { data: item, isLoading } = usePromptDetail(promptId);
  const updateMut = useUpdatePrompt();
  const deleteMut = useDeletePrompt();
  const resetMut = useResetPrompt();

  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [groupName, setGroupName] = useState('');
  const [output, setOutput] = useState<PromptOutput>('markdown');
  const [required, setRequired] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [promptText, setPromptText] = useState('');
  const [dirty, setDirty] = useState(false);

  // 详情加载后填充表单（每次打开/切换 promptId 重填一次）。
  useEffect(() => {
    if (!item) return;
    setLabel(item.label);
    setDescription(item.description);
    setGroupName(item.groupName);
    setOutput(item.output);
    setRequired(item.required);
    setEnabled(item.enabled);
    setPromptText(item.promptText);
    setDirty(false);
  }, [item?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const isSystem = item?.isSystem ?? false;
  const builtin = item?.builtin ?? false;

  const handleField = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setDirty(true);
  };

  const buildPatch = () => {
    if (!item) return null;
    const patch: Record<string, unknown> = {};
    if (label !== item.label) patch.label = label;
    if (promptText !== item.promptText) patch.promptText = promptText;
    if (!isSystem) {
      if (description !== item.description) patch.description = description;
      if (groupName !== item.groupName) patch.groupName = groupName;
      if (output !== item.output) patch.output = output;
      if (required !== item.required) patch.required = required;
      if (enabled !== item.enabled) patch.enabled = enabled;
    }
    return patch;
  };

  const handleSave = async () => {
    if (!item) return;
    const patch = buildPatch();
    if (!patch || Object.keys(patch).length === 0) {
      showToast('无待保存改动', 'info');
      return;
    }
    try {
      await updateMut.mutateAsync({ id: item.id, patch });
      showToast('已保存', 'success');
      setDirty(false);
      onClose();
    } catch (err) {
      const anyErr = err as { response?: { data?: { error?: string } } };
      showToast(`保存失败：${anyErr.response?.data?.error || (err instanceof Error ? err.message : String(err))}`, 'error');
    }
  };

  const handleReset = async () => {
    if (!item) return;
    if (!(await confirm({
      title: '恢复默认文本',
      description: '恢复该提示词为内置默认文本？当前编辑的正文将被覆盖，元数据（标签/分组等）保留。',
      confirmText: '恢复默认',
    }))) return;
    try {
      const refreshed = await resetMut.mutateAsync(item.id);
      setPromptText(refreshed.promptText);
      setDirty(false);
      showToast('已恢复默认', 'success');
    } catch (err) {
      const anyErr = err as { response?: { data?: { error?: string } } };
      showToast(`恢复失败：${anyErr.response?.data?.error || (err instanceof Error ? err.message : String(err))}`, 'error');
    }
  };

  const handleDelete = async () => {
    if (!item) return;
    if (!(await confirm({
      title: '删除提示词',
      description: `删除自定义提示词「${item.label}」？此操作不可撤销。`,
      confirmText: '删除',
      danger: true,
    }))) return;
    try {
      await deleteMut.mutateAsync(item.id);
      showToast('已删除', 'success');
      onClose();
    } catch (err) {
      const anyErr = err as { response?: { data?: { error?: string } } };
      showToast(`删除失败：${anyErr.response?.data?.error || (err instanceof Error ? err.message : String(err))}`, 'error');
    }
  };

  const busy = updateMut.isPending || deleteMut.isPending || resetMut.isPending;

  return (
    <>
    <DialogContent
      open={Boolean(promptId)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      title={item ? `编辑提示词 · ${item.label}` : '编辑提示词'}
      description={<span className="sr-only">编辑提示词的标签、正文与元数据。</span>}
      size="lg"
      className="max-w-[820px]"
      footer={item ? (
        <>
          <div className="mr-auto flex items-center gap-3">
            {builtin ? (
              <button type="button" className={textAction} onClick={() => void handleReset()} disabled={busy}>
                恢复默认
              </button>
            ) : (
              <button type="button" className={textActionDanger} onClick={() => void handleDelete()} disabled={busy}>
                删除
              </button>
            )}
          </div>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>取消</Button>
          </DialogClose>
          <Button loading={busy} onClick={() => void handleSave()} disabled={busy || !dirty}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </>
      ) : undefined}
    >
      {isLoading || !item ? (
        <div className="py-10 text-center text-[13.5px] text-ink-muted">加载中…</div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">{item.runnerKey === 'bid-analysis' ? '招标解析' : '废标检查'}</Badge>
            <Badge tone="neutral" className="font-mono">{item.itemKey}</Badge>
            {isSystem && <Badge tone="brand">系统</Badge>}
            {builtin ? <Badge tone="success">内置</Badge> : <Badge tone="warning">自定义</Badge>}
          </div>

          <div className="mt-3.5 flex flex-col gap-3">
            <Field label="标签" htmlFor="prompt-edit-label">
              <Input
                id="prompt-edit-label"
                type="text"
                value={label}
                onChange={(e) => handleField(setLabel)(e.target.value)}
              />
            </Field>

            {!isSystem && (
              <>
                <Field label="说明" htmlFor="prompt-edit-description">
                  <Input
                    id="prompt-edit-description"
                    type="text"
                    value={description}
                    onChange={(e) => handleField(setDescription)(e.target.value)}
                  />
                </Field>
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <Field label="分组" htmlFor="prompt-edit-group">
                    <Input
                      id="prompt-edit-group"
                      type="text"
                      value={groupName}
                      onChange={(e) => handleField(setGroupName)(e.target.value)}
                    />
                  </Field>
                  <Field label="输出格式" htmlFor="prompt-edit-output">
                    <Select
                      id="prompt-edit-output"
                      value={output}
                      onChange={(e) => handleField(setOutput)(e.target.value as PromptOutput)}
                    >
                      {OUTPUT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                  </Field>
                </div>
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <label
                    className={cn(
                      'flex h-10 items-center gap-2 text-[13px] font-semibold text-ink-secondary',
                      item.builtin && item.required && 'opacity-70',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-brand disabled:cursor-not-allowed"
                      checked={required}
                      disabled={item.builtin && item.required}
                      onChange={(e) => handleField(setRequired)(e.target.checked)}
                    />
                    必填项
                    {item.builtin && item.required ? <small className="font-medium text-ink-muted">（内置必填，不可关闭）</small> : null}
                  </label>
                  <label className="flex h-10 items-center gap-2 text-[13px] font-semibold text-ink-secondary">
                    <input
                      type="checkbox"
                      className="h-4 w-4 cursor-pointer accent-brand"
                      checked={enabled}
                      onChange={(e) => handleField(setEnabled)(e.target.checked)}
                    />
                    启用
                  </label>
                </div>
              </>
            )}

            <Field label="提示词正文" htmlFor="prompt-edit-text">
              <Textarea
                id="prompt-edit-text"
                className="min-h-[320px] resize-y font-mono text-[12.5px] leading-[1.6]"
                value={promptText}
                onChange={(e) => handleField(setPromptText)(e.target.value)}
                rows={18}
                spellCheck={false}
              />
            </Field>
          </div>
        </>
      )}
    </DialogContent>
    {confirmDialog}
    </>
  );
}

export default PromptEditDialog;
