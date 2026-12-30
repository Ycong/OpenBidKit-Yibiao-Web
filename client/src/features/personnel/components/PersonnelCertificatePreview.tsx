// 证书文件预览：大图画廊（图片/PDF）+ 备注 + 文件下载。
// 对标 AssetItemPreview；文件经 usePersonnelFileUrl 取 objectURL（Bearer 由 axios 注入）。
import { useEffect, useState } from 'react';
import { usePersonnelFileUrl, type PersonnelCertificate } from '../api/personnel';
import type { AssetFileMeta } from '../../asset-library/api/assetLibrary';
import { http } from '../../../shared/api/http';
import { Badge, Button, DialogContent } from '../../../shared/ui/primitives';
import { daysUntil, expiryLabel, expiryTone, metaText } from '../../../shared/ui/patterns';

interface PersonnelCertificatePreviewProps {
  open: boolean;
  profileId: string | null;
  cert: PersonnelCertificate | null;
  onClose: () => void;
}

function isImage(meta: AssetFileMeta): boolean {
  return meta.mimeType.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(meta.originalName);
}
function isPdf(meta: AssetFileMeta): boolean {
  return meta.mimeType === 'application/pdf' || /\.pdf$/i.test(meta.originalName);
}

async function downloadFile(profileId: string, certId: string, meta: AssetFileMeta) {
  try {
    const res = await http.get(`/personnel/${profileId}/certificates/${certId}/files/${meta.fileId}`, { responseType: 'blob' });
    const url = URL.createObjectURL(res.data as Blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = meta.originalName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // ignore
  }
}

function CertFileViewer({ profileId, certId, meta }: { profileId: string; certId: string; meta: AssetFileMeta }) {
  const url = usePersonnelFileUrl(profileId, certId, meta.fileId);
  if (!url) return <div className="flex h-64 items-center justify-center text-[13px] text-ink-muted">加载中…</div>;
  if (isImage(meta)) return <img className="max-h-[60vh] w-full object-contain" src={url} alt={meta.originalName} />;
  if (isPdf(meta)) return <iframe className="h-[60vh] w-full rounded-md border border-line" title={meta.originalName} src={url} />;
  return (
    <div className="flex h-64 flex-col items-center justify-center gap-3 text-[13px] text-ink-secondary">
      <span>该文件类型不支持在线预览</span>
      <Button variant="outline" onClick={() => void downloadFile(profileId, certId, meta)}>下载查看</Button>
    </div>
  );
}

function PersonnelCertificatePreview({ open, profileId, cert, onClose }: PersonnelCertificatePreviewProps) {
  const [activeIdx, setActiveIdx] = useState(0);
  useEffect(() => {
    setActiveIdx(0);
  }, [cert?.id]);

  if (!open || !cert || !profileId) return null;
  const safeIdx = activeIdx < cert.files.length ? activeIdx : 0;
  const active = cert.files[safeIdx];
  const d = daysUntil(cert.expiryDate);

  return (
    <DialogContent
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      size="lg"
      title={cert.certName}
      description={(
        <span className="flex flex-wrap items-center gap-1.5">
          {cert.certType && <Badge tone="neutral">{cert.certType}</Badge>}
          {cert.expiryDate && <Badge tone={expiryTone(d)}>{expiryLabel(d)}</Badge>}
        </span>
      )}
      footer={<Button variant="outline" onClick={onClose}>关闭</Button>}
    >
      <div className="flex flex-col gap-4">
        {cert.files.length === 0 ? (
          <div className="rounded-md border border-line bg-surface-subtle py-12 text-center text-[13px] text-ink-secondary">该证书暂无文件</div>
        ) : (
          <>
            <div className="flex min-h-[180px] items-center justify-center overflow-hidden rounded-md border border-line bg-surface-subtle">
              <CertFileViewer profileId={profileId} certId={cert.id} meta={active} />
            </div>
            <div className="flex flex-wrap gap-2">
              {cert.files.map((f, idx) => (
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
                    onClick={() => void downloadFile(profileId, cert.id, f)}
                    aria-label={`下载 ${f.originalName}`}
                  >
                    下载
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
        {cert.notes && (
          <div className="rounded-md border border-line bg-surface-subtle p-3">
            <div className={metaText}>备注</div>
            <p className="mt-1 text-[13px] leading-[1.6] text-ink">{cert.notes}</p>
          </div>
        )}
      </div>
    </DialogContent>
  );
}

export default PersonnelCertificatePreview;
