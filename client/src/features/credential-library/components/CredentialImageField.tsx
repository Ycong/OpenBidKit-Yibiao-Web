// 资信库分类图片字段：多图上传、带鉴权缩略图、自定义名称、删除。
// 复用于企业档案（profile）、员工（employee）、证书/业绩/其他资料（AssetItem）图片。
import { useEffect, useRef, useState } from 'react';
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
    <figure className="credential-image-tile">
      <div className="credential-image-thumb">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" title={`查看原图：${displayName}`}>
            <img src={url} alt={displayName} />
          </a>
        ) : (
          <span className="credential-image-loading">加载中…</span>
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
          className="text-button is-danger"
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
    <section className={`credential-image-field${wide ? ' is-wide' : ''}`}>
      <header className="credential-image-field-head">
        <div>
          <strong>{title}</strong>
          {hint ? <small>{hint}</small> : null}
        </div>
        <div className="credential-image-field-actions">
          <span className="credential-image-count">{images.length} 张</span>
          <button
            type="button"
            className="secondary-action"
            disabled={disabled || busy}
            onClick={() => inputRef.current?.click()}
          >
            {busy ? '上传中…' : '上传图片'}
          </button>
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
      {error ? <p className="credential-image-error" role="alert">{error}</p> : null}
      {images.length ? (
        <div className="credential-image-grid">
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
        <p className="credential-image-empty">暂无图片</p>
      )}
    </section>
  );
}

export default CredentialImageField;
