import { useState, type ClipboardEvent, type DragEvent } from 'react';
import { pickFiles } from '../api/filePicker';
import {
  AI_IMAGE_ACCEPT,
  AI_IMAGE_MAX_COUNT,
  createImageAttachmentDraft,
  formatAiImageSize,
  validateAiImageFileList,
  type ImageAttachmentDraft,
} from '../ai/imageAttachments';
import { cn } from '../lib/cn';
import { Button } from './primitives';
import { useToast } from './ToastProvider';

export interface ImageAttachmentPickerProps {
  drafts: ImageAttachmentDraft[];
  onChange: (drafts: ImageAttachmentDraft[]) => void;
  disabled?: boolean;
  disabledHint?: string;
}

const DEFAULT_DISABLED_HINT = '当前文本模型未开启「支持图片输入（多模态）」，请先在设置中开启后重试。';

/** 图片附件的选择、拖拽、粘贴与预览/移除；只保存浏览器内存草稿，提交时才上传。 */
export default function ImageAttachmentPicker({
  drafts,
  onChange,
  disabled = false,
  disabledHint = DEFAULT_DISABLED_HINT,
}: ImageAttachmentPickerProps) {
  const { showToast } = useToast();
  const [dragOver, setDragOver] = useState(false);
  const [reading, setReading] = useState(false);

  const addFiles = async (files: File[]) => {
    if (disabled || !files.length) return;
    const { accepted, errors } = validateAiImageFileList(files, drafts.length);
    errors.forEach((message) => showToast(message, 'error'));
    if (!accepted.length) return;
    setReading(true);
    try {
      const created = await Promise.all(accepted.map(createImageAttachmentDraft));
      onChange([...drafts, ...created]);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取图片失败', 'error');
    } finally {
      setReading(false);
    }
  };

  const chooseFiles = async () => {
    if (disabled) return;
    const files = await pickFiles({ accept: AI_IMAGE_ACCEPT, multiple: true });
    if (files?.length) await addFiles(files);
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.length) return;
    event.preventDefault();
    void addFiles(files);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    setDragOver(true);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (disabled) return;
    void addFiles(Array.from(event.dataTransfer.files || []));
  };

  const removeDraft = (key: string) => onChange(drafts.filter((draft) => draft.key !== key));

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-subtle p-3">
      <div className="flex items-center justify-between gap-3 text-[13px] text-ink">
        <strong>参考图片（可选）</strong>
        <span className="text-xs text-ink-muted">{drafts.length}/{AI_IMAGE_MAX_COUNT}</span>
      </div>
      {disabled ? (
        <p className="m-0 text-xs leading-[1.5] text-[var(--status-warning)]">{disabledHint}</p>
      ) : (
        <>
          <div
            className={cn(
              'flex flex-wrap items-center gap-2.5 rounded-[10px] border border-dashed border-line p-2.5 text-xs text-ink-muted outline-none transition-colors hover:border-brand hover:bg-brand-subtle focus-visible:border-brand focus-visible:bg-brand-subtle',
              dragOver && 'border-brand bg-brand-subtle',
            )}
            role="group"
            aria-label="添加参考图片：点击选择、拖拽图片到此处，或聚焦后粘贴"
            tabIndex={0}
            onPaste={handlePaste}
            onDragOver={handleDragOver}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
          >
            <Button variant="secondary" size="md" onClick={() => void chooseFiles()} disabled={reading || drafts.length >= AI_IMAGE_MAX_COUNT}>
              {reading ? '读取中...' : '选择图片'}
            </Button>
            <span>点击选择、拖拽图片到此处，或聚焦后粘贴</span>
          </div>
          <p className="m-0 text-xs leading-[1.5] text-ink-muted">
            最多 {AI_IMAGE_MAX_COUNT} 张，单张不超过 {formatAiImageSize(10 * 1024 * 1024)}，支持 PNG、JPEG、WebP、GIF、BMP。图片会随本次请求发送给多模态模型，仅作临时参考，不写入项目状态。
          </p>
        </>
      )}
      {drafts.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2" aria-label="已添加的参考图片">
          {drafts.map((draft) => (
            <div className="relative flex min-w-0 items-center gap-2 rounded-[10px] border border-line bg-surface p-1.5" key={draft.key}>
              {draft.previewUrl
                ? <img className="h-11 w-11 shrink-0 rounded-md object-cover" src={draft.previewUrl} alt={draft.name} title={draft.name} />
                : <div className="grid h-11 w-11 shrink-0 place-items-center rounded-md bg-surface-subtle text-xs text-ink-muted">{draft.name.slice(0, 2) || '图'}</div>}
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-xs text-ink" title={draft.name}>{draft.name}</span>
                <small className="text-[11px] text-ink-muted">{formatAiImageSize(draft.size)}</small>
              </div>
              <button
                type="button"
                className="ml-auto h-[22px] w-[22px] shrink-0 rounded-full border border-line bg-transparent p-0 leading-none text-ink-muted enabled:hover:border-current enabled:hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:opacity-50"
                aria-label={`移除图片 ${draft.name}`}
                title="移除图片"
                onClick={() => removeDraft(draft.key)}
                disabled={disabled}
              >×</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
