// 人员详情 Drawer：头部信息 + 证书列表（一人多证，每本独立到期）+ 添加/编辑/删除/预览证书。
import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Plus } from 'lucide-react';
import {
  usePersonnelProfile,
  useDeleteCertificate,
  type PersonnelCertificate,
  type PersonnelProfile,
} from '../api/personnel';
import { useToast } from '../../../shared/ui';
import { Badge, Button, ConfirmDialog } from '../../../shared/ui/primitives';
import { daysUntil, expiryLabel, expiryTone, metaText, textAction, textActionDanger } from '../../../shared/ui/patterns';
import PersonnelCertificateEditor from './PersonnelCertificateEditor';
import PersonnelCertificatePreview from './PersonnelCertificatePreview';

interface PersonnelProfileDetailProps {
  profileId: string | null;
  onClose: () => void;
  onEditProfile: (profile: PersonnelProfile) => void;
  onDeleteProfile: (profile: PersonnelProfile) => void;
}

function PersonnelProfileDetail({
  profileId,
  onClose,
  onEditProfile,
  onDeleteProfile,
}: PersonnelProfileDetailProps) {
  const { showToast } = useToast();
  const { data: profile, isLoading } = usePersonnelProfile(profileId);
  const deleteCertMut = useDeleteCertificate(profileId ?? '');

  const [editingCert, setEditingCert] = useState<PersonnelCertificate | null>(null);
  const [certEditorOpen, setCertEditorOpen] = useState(false);
  const [previewCert, setPreviewCert] = useState<PersonnelCertificate | null>(null);
  const [deletingCert, setDeletingCert] = useState<PersonnelCertificate | null>(null);

  // 关闭详情时清空内部弹窗状态
  useEffect(() => {
    if (!profileId) {
      setEditingCert(null);
      setCertEditorOpen(false);
      setPreviewCert(null);
      setDeletingCert(null);
    }
  }, [profileId]);

  const open = !!profileId;

  const handleAddCert = () => {
    setEditingCert(null);
    setCertEditorOpen(true);
  };
  const handleEditCert = (cert: PersonnelCertificate) => {
    setEditingCert(cert);
    setCertEditorOpen(true);
  };
  const handleDeleteCert = async () => {
    if (!deletingCert) return;
    try {
      await deleteCertMut.mutateAsync(deletingCert.id);
      showToast('已删除证书', 'success');
      setDeletingCert(null);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[520px] flex-col border-l border-line bg-surface-elevated shadow-lg focus:outline-none">
          <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
            <div className="min-w-0">
              <Dialog.Title className="text-sm font-semibold text-ink">人员资质详情</Dialog.Title>
              {profile ? (
                <Dialog.Description className="mt-1 text-xs text-ink-secondary">
                  {[profile.department, profile.position].filter(Boolean).join(' · ')}
                  {profile.phone ? ` · ${profile.phone}` : ''}
                </Dialog.Description>
              ) : null}
            </div>
            <Dialog.Close asChild>
              <button type="button" aria-label="关闭" className="rounded-md p-1 text-ink-muted hover:bg-surface-subtle hover:text-ink">×</button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {isLoading || !profile ? (
              <div className="py-12 text-center text-[13px] text-ink-muted">加载中…</div>
            ) : (
              <div className="flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <button type="button" className={textAction} onClick={() => onEditProfile(profile)}>编辑人员</button>
                    <button type="button" className={textActionDanger} onClick={() => onDeleteProfile(profile)}>删除人员</button>
                  </div>
                  {profile.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {profile.tags.map((t) => <Badge key={t} tone="neutral">{t}</Badge>)}
                    </div>
                  )}
                </div>
                {profile.notes && <p className="rounded-md border border-line bg-surface-subtle p-3 text-[13px] leading-[1.6] text-ink">{profile.notes}</p>}

                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between border-b border-line pb-2">
                    <h3 className="text-[15px] font-semibold text-ink tabular-nums">资质证书（{profile.certificates.length}）</h3>
                    <Button size="sm" onClick={handleAddCert}>
                      <Plus className="h-3.5 w-3.5" />
                      添加证书
                    </Button>
                  </div>

                  {profile.certificates.length === 0 ? (
                    <div className="rounded-md border border-line bg-surface-subtle py-10 text-center text-[13px] text-ink-secondary">暂无证书，点击「添加证书」开始建档</div>
                  ) : (
                    <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                      {profile.certificates.map((cert) => {
                        const d = daysUntil(cert.expiryDate);
                        return (
                          <li key={cert.id} className="flex flex-wrap items-start justify-between gap-3 p-3.5">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <strong className="truncate text-sm font-semibold text-ink" title={cert.certName}>{cert.certName}</strong>
                                <Badge tone={cert.expiryDate ? expiryTone(d) : 'neutral'}>
                                  {cert.expiryDate ? expiryLabel(d, cert.expiryDate) : '无到期'}
                                </Badge>
                              </div>
                              {cert.certType && <div className="mt-1 text-xs text-ink-secondary">{cert.certType}</div>}
                              <div className={`mt-1 flex flex-wrap gap-3 ${metaText}`}>
                                {cert.files.length > 0 && <span>{cert.files.length} 个文件</span>}
                                {cert.obtainedAt && <span>取得于 {cert.obtainedAt.slice(0, 10)}</span>}
                                {cert.notes && <span className="truncate" title={cert.notes}>{cert.notes}</span>}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                              {cert.files.length > 0 && <button type="button" className={textAction} onClick={() => setPreviewCert(cert)}>预览</button>}
                              <button type="button" className={textAction} onClick={() => handleEditCert(cert)}>编辑</button>
                              <button type="button" className={textActionDanger} onClick={() => setDeletingCert(cert)}>删除</button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>

      {certEditorOpen && profileId && (
        <PersonnelCertificateEditor
          profileId={profileId}
          cert={editingCert}
          onClose={() => setCertEditorOpen(false)}
        />
      )}
      <PersonnelCertificatePreview
        open={!!previewCert}
        profileId={profileId}
        cert={previewCert}
        onClose={() => setPreviewCert(null)}
      />
      <ConfirmDialog
        open={!!deletingCert}
        title="删除证书"
        description={`确认删除证书「${deletingCert?.certName ?? ''}」及其全部文件？此操作不可撤销。`}
        confirmText="删除"
        danger
        busy={deleteCertMut.isPending}
        onConfirm={() => void handleDeleteCert()}
        onCancel={() => { if (!deleteCertMut.isPending) setDeletingCert(null); }}
      />
    </Dialog.Root>
  );
}

export default PersonnelProfileDetail;
