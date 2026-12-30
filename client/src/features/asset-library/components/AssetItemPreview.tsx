// 资产/资质条目预览：大图画廊（图片/PDF）+ 备注 + 文件列表（逐个下载）。
// 文件字节经 useAssetFileUrl 取 objectURL（Bearer 由 axios 注入，URL 不泄露 token）。
import { useEffect, useState } from 'react';
import {
  useAssetFileUrl,
  type AssetLibraryId,
  type AssetItem,
  type AssetFileMeta,
} from '../api/assetLibrary';
import { http } from '../../../shared/api/http';
import { Badge, Button, DialogContent } from '../../../shared/ui/primitives';
import { daysUntil, expiryLabel, expiryTone, metaText } from '../../../shared/ui/patterns';

interface AssetItemPreviewProps {
  open: boolean;
  library: AssetLibraryId;
  item: AssetItem | null;
  onClose: () => void;
}

function isImage(meta: AssetFileMeta): boolean {
  return meta.mimeType.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(meta.originalName);
}
function isPdf(meta: AssetFileMeta): boolean {
  return meta.mimeType === 'application/pdf' || /\.pdf$/i.test(meta.originalName);
}

// 下载：重新取 blob（避免依赖 viewer 是否已渲染该文件），用临时 <a> 触发保存。
async function downloadFile(library: AssetLibraryId, id: string, meta: AssetFileMeta) {
  try {
    const res = await http.get(`/asset-library/${library}/${id}/files/${meta.fileId}`, { responseType: 'blob' });
    const url = URL.createObjectURL(res.data as Blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = meta.originalName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // ignore: 用户可重试
  }
}

function AssetFileViewer({ library, id, meta }: { library: AssetLibraryId; id: string; meta: AssetFileMeta }) {
  const url = useAssetFileUrl(library, id, meta.fileId);
  if (!url) return <div className="flex h-64 items-center justify-center text-[13px] text-ink-muted">加载中…</div>;
  if (isImage(meta)) {
    return <img className="max-h-[60vh] w-full object-contain" src={url} alt={meta.originalName} />;
  }
  if (isPdf(meta)) {
    return <iframe className="h-[60vh] w-full rounded-md border border-line" title={meta.originalName} src={url} />;
  }
  return (
    <div className="flex h-64 flex-col items-center justify-center gap-3 text-[13px] text-ink-secondary">
      <span>该文件类型不支持在线预览</span>
      <Button variant="outline" onClick={() => void downloadFile(library, id, meta)}>下载查看</Button>
    </div>
  );
}

function AssetItemPreview({ open, library, item, onClose }: AssetItemPreviewProps) {
  const [activeIdx, setActiveIdx] = useState(0);
  // 切换条目时重置到第一个文件（避免上一个条目的索引越界）
  useEffect(() => {
    setActiveIdx(0);
  }, [item?.id]);
  if (!item) return null;

  const safeIdx = activeIdx < item.files.length ? activeIdx : 0;
  const active = item.files[safeIdx];
  const d = daysUntil(item.expiryDate);

  return (
    <DialogContent
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      size="lg"
      title={item.name}
      description={(
        <span className="flex flex-wrap items-center gap-1.5">
          {item.expiryDate && <Badge tone={expiryTone(d)}>{expiryLabel(d)}</Badge>}
          {item.tags.map((t) => <Badge key={t} tone="neutral">{t}</Badge>)}
        </span>
      )}
      footer={<Button variant="outline" onClick={onClose}>关闭</Button>}
    >
      <div className="flex flex-col gap-4">
        {item.files.length === 0 ? (
          <div className="rounded-md border border-line bg-surface-subtle py-12 text-center text-[13px] text-ink-secondary">该条目暂无文件</div>
        ) : (
          <>
            <div className="flex min-h-[180px] items-center justify-center overflow-hidden rounded-md border border-line bg-surface-subtle">
              <AssetFileViewer library={library} id={item.id} meta={active} />
            </div>
            <div className="flex flex-wrap gap-2">
              {item.files.map((f, idx) => (
                <div
                  key={f.fileId}
                  className={`flex max-w-[220px] items-center gap-1 rounded-md border px-2 py-1.5 text-xs ${idx === safeIdx ? 'border-brand bg-brand-subtle text-brand' : 'border-line bg-surface text-ink-secondary'}`}
                >
                  <button type="button" className="min-w-0 truncate" onClick={() => setActiveIdx(idx)} title={f.originalName}>
                    {f.originalName}
                  </button>
                  <button
                    type="button"
                    className="shrink-0 text-brand hover:underline"
                    onClick={() => void downloadFile(library, item.id, f)}
                    aria-label={`下载 ${f.originalName}`}
                  >
                    下载
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {item.notes && (
          <div className="rounded-md border border-line bg-surface-subtle p-3">
            <div className={metaText}>备注</div>
            <p className="mt-1 text-[13px] leading-[1.6] text-ink">{item.notes}</p>
          </div>
        )}
      </div>
    </DialogContent>
  );
}

export default AssetItemPreview;
