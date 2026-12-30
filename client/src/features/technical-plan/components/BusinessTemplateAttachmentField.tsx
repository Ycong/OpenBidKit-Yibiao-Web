// 商务模板附件字段（Web）：支持本地图片多选上传、从已上传图片选择，以及从资信库（公司/人员/资信库）选图。
// 一个附件控件只放一张图片（与 C# fill-template-fields 契约一致；多图材料由 parts 拆成多个字段）；
// 两种来源都会由服务端落到工作区 technical-plan/bid-template/attachments/，
// 字段值保存的是工作区相对路径，可直接交给 fill-template-fields 的 image。
// 从资信库选图时会记录字段 ↔ 资信库证据绑定（evidence.json），便于追溯与缺件核验。
import * as Popover from '@radix-ui/react-popover';
import { useEffect, useMemo, useRef, useState } from 'react';
import { http } from '../../../shared/api/http';
import type { BidTemplateAssetImage, BidTemplateAttachment, BidTemplateEvidenceBinding } from '../../../shared/api/technical-plan';
import { cn } from '../../../shared/lib/cn';
import { Button, Input, Select } from '../../../shared/ui/primitives';

interface BusinessTemplateAttachmentFieldProps {
  fieldId: string;
  fieldName: string;
  value: string;
  disabled?: boolean;
  assetImages: BidTemplateAssetImage[];
  assetsLoading?: boolean;
  assetsError?: string;
  /** 已上传到工作区附件目录的图片（供同字段重新选择或多字段共用）。 */
  attachments?: BidTemplateAttachment[];
  /** 当前字段的资信库证据绑定（若图片来自资信库）。 */
  binding?: BidTemplateEvidenceBinding | null;
  onChange: (path: string) => void;
  onBindingChange?: (binding: BidTemplateEvidenceBinding | null) => void;
  onAttachmentsChange?: (attachments: BidTemplateAttachment[]) => void;
}

const ATTACHMENT_PREFIX = 'technical-plan/bid-template/attachments/';
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENT_FILES = 12;
const ATTACHMENT_MAX_DIMENSION = 10000;
const ATTACHMENT_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/bmp';

function useBlobUrl(url: string | null): string | null {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    setBlobUrl(null);
    if (!url) return;
    let cancelled = false;
    let created: string | null = null;
    http.get(url, { responseType: 'blob' })
      .then((res) => {
        if (cancelled) return;
        created = URL.createObjectURL(res.data as Blob);
        setBlobUrl(created);
      })
      .catch(() => {
        if (!cancelled) setBlobUrl(null);
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [url]);
  return blobUrl;
}

function AttachmentThumb({ url, alt, className }: { url: string | null; alt: string; className?: string }) {
  const blobUrl = useBlobUrl(url);
  if (!url) return null;
  if (!blobUrl) {
    return (
      <span
        className={cn('inline-block h-11 w-11 flex-none rounded-lg border border-brand-subtle bg-brand-subtle', className)}
        aria-label={`${alt}预览加载中`}
      />
    );
  }
  return (
    <img
      className={cn('inline-block h-11 w-11 flex-none rounded-lg border border-brand-subtle bg-brand-subtle object-cover', className)}
      src={blobUrl}
      alt={alt}
    />
  );
}

function displayName(value: string): string {
  const base = value.split('/').filter(Boolean).pop() || value;
  return base.replace(/^\d+-[0-9a-f]{8}-/, '');
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export default function BusinessTemplateAttachmentField({
  fieldId,
  fieldName,
  value,
  disabled,
  assetImages,
  assetsLoading,
  assetsError,
  attachments = [],
  binding,
  onChange,
  onBindingChange,
  onAttachmentsChange,
}: BusinessTemplateAttachmentFieldProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [importingId, setImportingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [keyword, setKeyword] = useState('');

  const isWorkspaceAttachment = value.startsWith(ATTACHMENT_PREFIX);
  const workspacePreviewUrl = isWorkspaceAttachment
    ? `/technical-plan/bid-template/attachments/${encodeURIComponent(value.slice(ATTACHMENT_PREFIX.length))}`
    : null;
  const activeBinding = binding && binding.path === value ? binding : null;

  const filteredImages = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return assetImages;
    return assetImages.filter((image) => `${image.libraryLabel} ${image.group} ${image.label} ${image.name}`.toLowerCase().includes(kw));
  }, [assetImages, keyword]);

  const groupedImages = useMemo(() => {
    const map = new Map<string, BidTemplateAssetImage[]>();
    for (const image of filteredImages) {
      const key = `${image.libraryLabel} · ${image.group}${image.label && image.label !== image.group ? ` · ${image.label}` : ''}`;
      const list = map.get(key) || [];
      list.push(image);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [filteredImages]);

  const api = () => window.yibiao?.technicalPlan;

  const handleUpload = async (fileList: FileList | null) => {
    const files = Array.from(fileList || []);
    if (!files.length || uploading) return;
    const client = api();
    const uploader = client?.uploadBidTemplateAttachments
      ? (list: File[]) => client.uploadBidTemplateAttachments!(list)
      : client?.uploadBidTemplateAttachment
        ? async (list: File[]) => {
          const attachments: BidTemplateAttachment[] = [];
          let last: { attachment: BidTemplateAttachment } | null = null;
          for (const file of list) {
            last = await client.uploadBidTemplateAttachment!(file);
            if (last?.attachment) attachments.push(last.attachment);
          }
          return { ok: true, attachments, ...(last?.attachment ? { attachment: last.attachment } : {}) };
        }
        : null;
    if (!uploader) {
      setError('当前环境不支持上传图片。');
      return;
    }
    if (files.length > MAX_ATTACHMENT_FILES) {
      setError(`一次最多上传 ${MAX_ATTACHMENT_FILES} 张图片。`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const tooLarge = files.find((file) => file.size > MAX_ATTACHMENT_BYTES);
    if (tooLarge) {
      setError(`附件图片过大（${formatSize(tooLarge.size)}），单张不能超过 ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB。`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setUploading(true);
    setError('');
    setNotice('');
    try {
      const result = await uploader(files);
      const uploaded = Array.isArray(result?.attachments) && result.attachments.length
        ? result.attachments
        : result?.attachment ? [result.attachment] : [];
      if (!uploaded.length) throw new Error('上传未返回附件路径');
      const merged = [
        ...uploaded,
        ...attachments.filter((item) => !uploaded.some((entry) => entry.path === item.path)),
      ];
      onAttachmentsChange?.(merged);
      onChange(uploaded[0].path);
      if (activeBinding) onBindingChange?.(null);
      setNotice(uploaded.length > 1
        ? `已上传 ${uploaded.length} 张图片，当前字段使用第 1 张；其余可在下方“已上传图片”中选择。`
        : '');
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传图片失败');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePickAsset = async (image: BidTemplateAssetImage) => {
    if (importingId) return;
    const client = api();
    if (!client?.importBidTemplateAttachmentFromAsset) {
      setError('当前环境不支持从资信库选图。');
      return;
    }
    setImportingId(image.id);
    setError('');
    setNotice('');
    try {
      const result = await client.importBidTemplateAttachmentFromAsset({
        library: image.library,
        itemId: image.itemId,
        fileId: image.fileId,
        ...(image.certId ? { certId: image.certId } : {}),
        ...(fieldId ? { fieldId } : {}),
      });
      if (!result?.attachment?.path) throw new Error('导入未返回附件路径');
      onChange(result.attachment.path);
      if (result.binding) onBindingChange?.(result.binding);
      else onBindingChange?.(null);
      onAttachmentsChange?.([
        result.attachment,
        ...attachments.filter((item) => item.path !== result.attachment.path),
      ]);
      setPickerOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入资信库图片失败');
    } finally {
      setImportingId('');
    }
  };

  const handleRemove = () => {
    onChange('');
    if (activeBinding) onBindingChange?.(null);
    setNotice('');
  };

  return (
    <div className="grid gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        {value ? (
          <>
            <AttachmentThumb url={workspacePreviewUrl} alt={fieldName} />
            <code className="min-w-0 flex-1 truncate text-xs text-ink [font-family:inherit]" title={value}>{displayName(value)}</code>
            <button
              type="button"
              className="flex-none rounded-lg border border-[var(--status-danger)] bg-transparent px-2 py-0.5 text-xs text-[var(--status-danger)] disabled:cursor-not-allowed disabled:opacity-50"
              onClick={handleRemove}
              disabled={disabled || uploading || Boolean(importingId)}
            >
              移除
            </button>
          </>
        ) : (
          <span className="text-xs text-ink-secondary">尚未选择附件图片</span>
        )}
      </div>
      {activeBinding && (
        <p className="m-0 text-xs text-[var(--status-success)]">
          已绑定资信库证据：{[activeBinding.libraryLabel, activeBinding.group, activeBinding.label].filter(Boolean).join(' · ') || activeBinding.library}
          {activeBinding.name ? `（${activeBinding.name}）` : ''}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept={ATTACHMENT_ACCEPT}
          multiple
          className="sr-only"
          aria-label={`${fieldName}：上传本地图片（可多选）`}
          onChange={(event) => void handleUpload(event.target.files)}
          disabled={disabled || uploading}
        />
        <Button
          variant="secondary"
          size="sm"
          type="button"
          className="h-auto px-2.5 py-1 text-xs"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled || uploading || Boolean(importingId)}
        >
          {uploading ? '正在上传…' : '上传图片（可多选）'}
        </Button>
        <Popover.Root open={pickerOpen} onOpenChange={setPickerOpen}>
          <Popover.Trigger asChild>
            <Button
              variant="secondary"
              size="sm"
              type="button"
              className="h-auto px-2.5 py-1 text-xs"
              disabled={disabled || uploading || Boolean(importingId)}
            >
              从资信库选图
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="z-[120] grid max-h-[420px] w-[min(560px,calc(100vw-48px))] grid-rows-[auto_minmax(0,1fr)] rounded-[10px] border border-line bg-surface p-3.5 text-ink shadow-[var(--yb-shadow-sm)]"
              side="bottom"
              align="start"
              sideOffset={6}
            >
              <div className="grid gap-2 border-b border-brand-subtle pb-2.5">
                <strong className="text-[13px]">资信库图片</strong>
                <Input
                  type="search"
                  compact
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  placeholder="搜索资质名称、人员或文件"
                  aria-label="搜索资信库图片"
                  className="rounded-[10px] border-brand-subtle bg-surface text-xs"
                />
              </div>
              <div className="grid min-h-20 content-start gap-3 overflow-auto pt-2.5">
                {assetsLoading ? (
                  <div className="px-3 py-[18px] text-center text-xs leading-[1.6] text-ink-secondary">正在读取资信库图片…</div>
                ) : assetsError ? (
                  <div className="px-3 py-[18px] text-center text-xs leading-[1.6] text-[var(--status-danger)]">{assetsError}</div>
                ) : groupedImages.length ? (
                  groupedImages.map(([group, images]) => (
                    <section key={group}>
                      <h4 className="mb-1.5 mt-0 text-xs font-bold text-brand">{group}</h4>
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
                        {images.map((image) => {
                          const selected = Boolean(value && image.name && value.endsWith(image.name));
                          return (
                            <button
                              key={image.id}
                              type="button"
                              className={`grid cursor-pointer grid-cols-[40px_minmax(0,1fr)] items-center gap-2 rounded-[10px] border bg-brand-subtle p-1.5 text-left text-xs text-ink transition-colors enabled:hover:border-brand disabled:cursor-default disabled:opacity-70 ${selected ? 'border-brand ring-2 ring-brand/10' : 'border-brand-subtle'}`}
                              onClick={() => void handlePickAsset(image)}
                              disabled={Boolean(importingId)}
                              title={`${group} · ${image.name}`}
                            >
                              <AttachmentThumb url={image.fileUrl} alt={image.name} className="h-10 w-10" />
                              <span className="truncate">{importingId === image.id ? '正在导入…' : image.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ))
                ) : (
                  <div className="px-3 py-[18px] text-center text-xs leading-[1.6] text-ink-secondary">
                    {assetImages.length ? '没有匹配的资信库图片' : '资信库中还没有图片，可先在「知识库 → 资质库」上传公司资质或人员证书图片。'}
                  </div>
                )}
              </div>
              <Popover.Arrow className="fill-ink" />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      {attachments.length > 0 && (
        <label className="flex items-center gap-2 text-xs text-ink-secondary">
          <span>已上传图片</span>
          <Select
            value={isWorkspaceAttachment ? value : ''}
            disabled={disabled || uploading || Boolean(importingId)}
            onChange={(event) => {
              const next = event.target.value;
              onChange(next);
              if (!binding || binding.path !== next) onBindingChange?.(null);
            }}
            aria-label={`${fieldName}：从已上传图片选择`}
            className="h-auto w-auto min-w-0 flex-1 rounded-lg border-brand-subtle px-1.5 py-[3px] text-xs"
          >
            <option value="">请选择已上传图片</option>
            {attachments.map((attachment) => (
              <option key={attachment.path} value={attachment.path}>
                {attachment.name}（{formatSize(attachment.size)}）
              </option>
            ))}
          </Select>
        </label>
      )}
      <p className="m-0 text-[11px] text-ink-secondary">
        一个附件字段只放一张图片（多图材料会在字段列表中拆为多个附件字段）；单张 ≤ {MAX_ATTACHMENT_BYTES / 1024 / 1024} MB，单边 ≤ {ATTACHMENT_MAX_DIMENSION} 像素。
      </p>
      {notice && <p className="m-0 text-xs text-[var(--status-success)]">{notice}</p>}
      {error && <p className="m-0 text-xs text-[var(--status-danger)]" role="alert">{error}</p>}
    </div>
  );
}
