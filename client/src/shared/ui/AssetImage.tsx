import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { http } from '../api/http';

// 正文里的配图引用是 yibiao-asset://generated-images/<文件名>（与桌面版一致）；
// 浏览器无法直接加载该协议，这里按项目作用域接口拉取图片字节并转成 blob URL 显示。
const ASSET_PATTERN = /^yibiao-asset:\/\/(generated-images|imported-images)\/([^?#]+)/i;

export function isAssetImageSrc(src: string): boolean {
  return ASSET_PATTERN.test(String(src || '').trim());
}

function parseAssetImageSrc(src: string): { bucket: string; file: string } | null {
  const match = ASSET_PATTERN.exec(String(src || '').trim());
  if (!match) return null;
  let file: string;
  try {
    file = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if (!file || file.includes('/') || file.includes('\\') || file.includes('..')) return null;
  return { bucket: match[1].toLowerCase(), file };
}

interface AssetImageProps {
  src: string;
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  decoding?: 'async' | 'sync' | 'auto';
  previewTitle?: string;
  onPreview?: (resolvedSrc: string, alt: string) => void;
}

export function AssetImage({ src, alt, className, loading, decoding, previewTitle, onPreview }: AssetImageProps) {
  const asset = useMemo(() => parseAssetImageSrc(src), [src]);
  const [objectUrl, setObjectUrl] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!asset) {
      setObjectUrl('');
      setFailed(true);
      return undefined;
    }
    let cancelled = false;
    let created = '';
    setObjectUrl('');
    setFailed(false);
    http
      .get(`/illustrations/${asset.bucket}/${encodeURIComponent(asset.file)}`, { responseType: 'blob' })
      .then((response) => {
        if (cancelled) return;
        created = URL.createObjectURL(response.data as Blob);
        setObjectUrl(created);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [asset?.bucket, asset?.file]);

  if (failed) {
    return (
      <span className={['asset-image-fallback', className].filter(Boolean).join(' ')} role="img" aria-label={alt}>
        {alt || '配图加载失败'}
      </span>
    );
  }
  if (!objectUrl) {
    return <span className={['asset-image-loading', className].filter(Boolean).join(' ')}>{alt ? `${alt}（加载中…）` : '配图加载中…'}</span>;
  }

  const previewEnabled = Boolean(onPreview);
  const handlePreview = () => {
    if (previewEnabled) onPreview?.(objectUrl, alt);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLImageElement>) => {
    if (!previewEnabled || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    handlePreview();
  };

  return (
    <img
      src={objectUrl}
      alt={alt}
      className={className}
      loading={loading}
      decoding={decoding}
      role={previewEnabled ? 'button' : undefined}
      tabIndex={previewEnabled ? 0 : undefined}
      title={previewEnabled ? previewTitle : undefined}
      onClick={previewEnabled ? handlePreview : undefined}
      onKeyDown={previewEnabled ? handleKeyDown : undefined}
    />
  );
}
