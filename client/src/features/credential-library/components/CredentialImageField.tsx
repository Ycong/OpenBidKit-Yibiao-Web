// 资信库分类图片字段：多图上传、带鉴权缩略图、自定义名称、删除。
// 复用于企业档案（profile）、员工（employee）、证书/业绩/其他资料（AssetItem）图片。
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../shared/ui/primitives';
import { textActionDanger } from '../../../shared/ui/patterns';
import { useCredentialFileUrl } from '../api/credentialLibrary';
import type { CredentialImage } from '../types';

interface CredentialImageFieldProps {
  title: string;
  hint?: string;
  fieldKey: string;
  images: CredentialImage[];
  disabled?: boolean;
  onUpload: (fieldKey: string, files: File[]) => Promise<void>;
  onDelete: (image: CredentialImage) => Promise<void>;
  onRename?: (image: CredentialImage, customName: string) => Promise<void>;
  wide?: boolean;
}

interface CredentialImageTileProps {
  image: CredentialImage;
  disabled?: boolean;
  onDelete: (image: CredentialImage) => Promise<void>;
  onRename?: (image: CredentialImage, customName: string) => Promise<void>;
}

function CredentialImageTile({ image, disabled, onDelete, onRename }: CredentialImageTileProps) {
  const url = useCredentialFileUrl(image.fileUrl);
  const [name, setName] = useState(image.customName || '');
  useEffect(() => { setName(image.customName || ''); }, [image.customName]);
  const displayName = image.customName || image.originalName;

  return (
    <figure className="m-0 flex flex-col gap-1.5 rounded-md border border-line bg-surface-subtle p-1.5 text-xs text-ink-secondary">
      <div className="h-[84px] w-full rounded bg-surface">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" title={`查看原图：${displayName}`}>
            <img src={url} alt={displayName} />
          </a>
        ) : (
          <span className="text-xs text-ink-muted">加载中…</span>
        )}
      </div>
      <figcaption>
        {onRename ? (
          <input
            type="text"
            value={name}
            placeholder={image.originalName}
            disabled={disabled}
            aria-label="图片名称"
            onChange={(event) => setName(event.target.value)}
            onBlur={() => {
              if ((name || '') !== (image.customName || '')) void onRename(image, name);
            }}
          />
        ) : (
          <span title={displayName}>{displayName}</span>
        )}
        <button
          type="button"
          className={textActionDanger}
          disabled={disabled}
          onClick={() => void onDelete(image)}
        >
          删除
        </button>
      </figcaption>
      <small title={image.originalName}>{image.originalName}</small>
    </figure>
  );
}

function CredentialImageField({
  title,
  hint,
  fieldKey,
  images,
  disabled,
  onUpload,
  onDelete,
  onRename,
  wide,
}: CredentialImageFieldProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length || busy) return;
    const files = Array.from(fileList);
    setBusy(true);
    setError('');
    try {
      await onUpload(fieldKey, files);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传图片失败');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <section className={`flex flex-col gap-2.5 rounded-lg border border-line bg-surface px-4 py-3.5${wide ? ' col-span-full' : ''}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <strong>{title}</strong>
          {hint ? <small>{hint}</small> : null}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-ink-muted">{images.length} 张</span>
          <Button
            variant="outline"
            disabled={disabled || busy}
            onClick={() => inputRef.current?.click()}
          >
            {busy ? '上传中…' : '上传图片'}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/jpg,image/webp,image/gif,image/bmp"
            multiple
            hidden
            onChange={(event) => void handleFiles(event.target.files)}
          />
        </div>
      </header>
      {error ? <p className="text-xs text-ink-muted" role="alert">{error}</p> : null}
      {images.length ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2.5">
          {images.map((image) => (
            <CredentialImageTile
              key={image.imageId}
              image={image}
              disabled={disabled || busy}
              onDelete={onDelete}
              onRename={onRename}
            />
          ))}
        </div>
      ) : (
        <p className="text-xs text-ink-muted">暂无图片</p>
      )}
    </section>
  );
}

export default CredentialImageField;
