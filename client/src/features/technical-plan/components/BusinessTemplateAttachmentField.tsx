// 商务模板附件字段（Web）：支持本地图片上传与从资信库（公司资质 / 人员资质）选图。
// 两种来源都会由服务端落到工作区 technical-plan/bid-template/attachments/，
// 字段值保存的是工作区相对路径，可直接交给 fill-template-fields 的 image。
import * as Popover from '@radix-ui/react-popover';
import { useEffect, useMemo, useRef, useState } from 'react';
import { http } from '../../../shared/api/http';
import type { BidTemplateAssetImage } from '../../../shared/api/technical-plan';

interface BusinessTemplateAttachmentFieldProps {
  fieldName: string;
  value: string;
  disabled?: boolean;
  assetImages: BidTemplateAssetImage[];
  assetsLoading?: boolean;
  assetsError?: string;
  onChange: (path: string) => void;
}

const ATTACHMENT_PREFIX = 'technical-plan/bid-template/attachments/';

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

function AttachmentThumb({ url, alt }: { url: string | null; alt: string }) {
  const blobUrl = useBlobUrl(url);
  if (!url) return null;
  if (!blobUrl) return <span className="business-template-attachment-thumb is-loading" aria-label={`${alt}预览加载中`} />;
  return <img className="business-template-attachment-thumb" src={blobUrl} alt={alt} />;
}

function displayName(value: string): string {
  const base = value.split('/').filter(Boolean).pop() || value;
  return base.replace(/^\d+-[0-9a-f]{8}-/, '');
}

export default function BusinessTemplateAttachmentField({
  fieldName,
  value,
  disabled,
  assetImages,
  assetsLoading,
  assetsError,
  onChange,
}: BusinessTemplateAttachmentFieldProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [importingId, setImportingId] = useState('');
  const [error, setError] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [keyword, setKeyword] = useState('');

  const isWorkspaceAttachment = value.startsWith(ATTACHMENT_PREFIX);
  const workspacePreviewUrl = isWorkspaceAttachment
    ? `/technical-plan/bid-template/attachments/${encodeURIComponent(value.slice(ATTACHMENT_PREFIX.length))}`
    : null;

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

  const handleUpload = async (file: File | undefined) => {
    if (!file || uploading) return;
    const client = api();
    if (!client?.uploadBidTemplateAttachment) {
      setError('当前环境不支持上传图片。');
      return;
    }
    setUploading(true);
    setError('');
    try {
      const result = await client.uploadBidTemplateAttachment(file);
      if (!result?.attachment?.path) throw new Error('上传未返回附件路径');
      onChange(result.attachment.path);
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
    try {
      const result = await client.importBidTemplateAttachmentFromAsset({
        library: image.library,
        itemId: image.itemId,
        fileId: image.fileId,
        ...(image.certId ? { certId: image.certId } : {}),
      });
      if (!result?.attachment?.path) throw new Error('导入未返回附件路径');
      onChange(result.attachment.path);
      setPickerOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入资信库图片失败');
    } finally {
      setImportingId('');
    }
  };

  return (
    <div className="business-template-attachment-field">
      <div className="business-template-attachment-current">
        {value ? (
          <>
            <AttachmentThumb url={workspacePreviewUrl} alt={fieldName} />
            <code title={value}>{displayName(value)}</code>
            <button type="button" className="business-template-attachment-clear" onClick={() => onChange('')} disabled={disabled || uploading || Boolean(importingId)}>
              移除
            </button>
          </>
        ) : (
          <span className="business-template-attachment-empty">尚未选择附件图片</span>
        )}
      </div>
      <div className="business-template-attachment-actions">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp,image/bmp"
          className="business-template-attachment-file-input"
          aria-label={`${fieldName}：上传本地图片`}
          onChange={(event) => void handleUpload(event.target.files?.[0])}
          disabled={disabled || uploading}
        />
        <button
          type="button"
          className="secondary-action"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled || uploading || Boolean(importingId)}
        >
          {uploading ? '正在上传…' : '上传图片'}
        </button>
        <Popover.Root open={pickerOpen} onOpenChange={setPickerOpen}>
          <Popover.Trigger asChild>
            <button type="button" className="secondary-action" disabled={disabled || uploading || Boolean(importingId)}>
              从资信库选图
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className="business-template-asset-popover" side="bottom" align="start" sideOffset={6}>
              <div className="business-template-asset-popover-head">
                <strong>资信库图片</strong>
                <input
                  type="search"
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  placeholder="搜索资质名称、人员或文件"
                  aria-label="搜索资信库图片"
                />
              </div>
              <div className="business-template-asset-popover-body">
                {assetsLoading ? (
                  <div className="business-template-asset-state">正在读取资信库图片…</div>
                ) : assetsError ? (
                  <div className="business-template-asset-state is-error">{assetsError}</div>
                ) : groupedImages.length ? (
                  groupedImages.map(([group, images]) => (
                    <section key={group} className="business-template-asset-group">
                      <h4>{group}</h4>
                      <div className="business-template-asset-grid">
                        {images.map((image) => (
                          <button
                            key={image.id}
                            type="button"
                            className={`business-template-asset-option${value && image.name && value.endsWith(image.name) ? ' is-selected' : ''}`}
                            onClick={() => void handlePickAsset(image)}
                            disabled={Boolean(importingId)}
                            title={`${group} · ${image.name}`}
                          >
                            <AttachmentThumb url={image.fileUrl} alt={image.name} />
                            <span>{importingId === image.id ? '正在导入…' : image.name}</span>
                          </button>
                        ))}
                      </div>
                    </section>
                  ))
                ) : (
                  <div className="business-template-asset-state">
                    {assetImages.length ? '没有匹配的资信库图片' : '资信库中还没有图片，可先在「知识库 → 资质库」上传公司资质或人员证书图片。'}
                  </div>
                )}
              </div>
              <Popover.Arrow className="business-template-asset-arrow" />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      {error && <p className="business-template-attachment-error" role="alert">{error}</p>}
    </div>
  );
}
