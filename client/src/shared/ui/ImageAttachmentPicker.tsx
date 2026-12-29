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
    <div className="image-attachment-field">
      <div className="image-attachment-head">
        <strong>参考图片（可选）</strong>
        <span>{drafts.length}/{AI_IMAGE_MAX_COUNT}</span>
      </div>
      {disabled ? (
        <p className="image-attachment-hint is-disabled">{disabledHint}</p>
      ) : (
        <>
          <div
            className={`image-attachment-dropzone${dragOver ? ' is-dragover' : ''}`}
            role="group"
            aria-label="添加参考图片：点击选择、拖拽图片到此处，或聚焦后粘贴"
            tabIndex={0}
            onPaste={handlePaste}
            onDragOver={handleDragOver}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
          >
            <button type="button" className="secondary-action" onClick={() => void chooseFiles()} disabled={reading || drafts.length >= AI_IMAGE_MAX_COUNT}>
              {reading ? '读取中...' : '选择图片'}
            </button>
            <span>点击选择、拖拽图片到此处，或聚焦后粘贴</span>
          </div>
          <p className="image-attachment-hint">
            最多 {AI_IMAGE_MAX_COUNT} 张，单张不超过 {formatAiImageSize(10 * 1024 * 1024)}，支持 PNG、JPEG、WebP、GIF、BMP。图片会随本次请求发送给多模态模型，仅作临时参考，不写入项目状态。
          </p>
        </>
      )}
      {drafts.length > 0 && (
        <div className="image-attachment-list" aria-label="已添加的参考图片">
          {drafts.map((draft) => (
            <div className="image-attachment-item" key={draft.key}>
              {draft.previewUrl
                ? <img src={draft.previewUrl} alt={draft.name} title={draft.name} />
                : <div className="image-attachment-placeholder">{draft.name.slice(0, 2) || '图'}</div>}
              <div className="image-attachment-meta">
                <span title={draft.name}>{draft.name}</span>
                <small>{formatAiImageSize(draft.size)}</small>
              </div>
              <button
                type="button"
                className="image-attachment-remove"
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
