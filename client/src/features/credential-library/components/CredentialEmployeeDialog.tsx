// 员工档案编辑弹窗：人员详情 + 人员分类图片 + 人员证书（保留 Web 一人多证能力）。
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import { Button, DialogContent, Input, Select, Textarea } from '../../../shared/ui/primitives';
import { textAction, textActionDanger } from '../../../shared/ui/patterns';
import {
  useAddCertificate,
  useCreateProfile,
  useDeleteCertificate,
  useUpdateCertificate,
  useUpdateProfile,
  type CertificateInput,
  type ProfileInput,
} from '../../personnel/api/personnel';
import {
  addCredentialImages,
  deleteCredentialImage,
  updateCredentialImage,
} from '../api/credentialLibrary';
import { EMPLOYEE_IMAGE_FIELDS, type CredentialEmployee, type CredentialImage, type CredentialSnapshot } from '../types';
import CredentialImageField from './CredentialImageField';

interface CredentialEmployeeDialogProps {
  open: boolean;
  employee: CredentialEmployee | null;
  images: CredentialImage[];
  onClose: () => void;
  onSnapshot: (snapshot: CredentialSnapshot) => void;
  onRefresh: () => Promise<void>;
}

interface EmployeeDraft {
  name: string;
  idNumber: string;
  position: string;
  professionalTitle: string;
  gender: string;
  phone: string;
  idValidityMode: string;
  idValidFrom: string;
  idValidTo: string;
  education: string;
  school: string;
  major: string;
  introduction: string;
  department: string;
  notes: string;
}

interface CertDraft {
  id: string;
  certName: string;
  certType: string;
  expiryDate: string;
  obtainedAt: string;
  notes: string;
  files: File[];
}

function FormField({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`flex flex-col gap-1.5 text-xs text-ink-secondary${wide ? ' col-span-full' : ''}`}>
      <span className="font-medium">{label}</span>
      {children}
      {hint ? <small className="text-[11px] text-ink-muted">{hint}</small> : null}
    </label>
  );
}

function emptyDraft(): EmployeeDraft {
  return {
    name: '',
    idNumber: '',
    position: '',
    professionalTitle: '',
    gender: '',
    phone: '',
    idValidityMode: '',
    idValidFrom: '',
    idValidTo: '',
    education: '',
    school: '',
    major: '',
    introduction: '',
    department: '',
    notes: '',
  };
}

function emptyCertDraft(): CertDraft {
  return { id: '', certName: '', certType: '', expiryDate: '', obtainedAt: '', notes: '', files: [] };
}

function dateInput(value: string | null | undefined): string {
  return value ? String(value).slice(0, 10) : '';
}

function CredentialEmployeeDialog({ open, employee, images, onClose, onSnapshot, onRefresh }: CredentialEmployeeDialogProps) {
  const { showToast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [draft, setDraft] = useState<EmployeeDraft>(emptyDraft);
  const [certDraft, setCertDraft] = useState<CertDraft | null>(null);
  const [busy, setBusy] = useState('');
  const createProfile = useCreateProfile();
  const updateProfile = useUpdateProfile();
  const employeeId = employee?.employeeId || '';
  const addCertificate = useAddCertificate(employeeId);
  const updateCertificate = useUpdateCertificate(employeeId);
  const deleteCertificate = useDeleteCertificate(employeeId);
  const isEdit = Boolean(employee);

  useEffect(() => {
    if (!open) {
      setCertDraft(null);
      return;
    }
    // 仅在打开/切换人员时用最新快照初始化草稿；上传图片或刷新证书后不重置正在编辑的字段。
    const current = employee;
    setDraft(current ? {
      name: current.name,
      idNumber: current.idNumber,
      position: current.position,
      professionalTitle: current.professionalTitle,
      gender: current.gender,
      phone: current.phone,
      idValidityMode: current.idValidityMode,
      idValidFrom: current.idValidFrom,
      idValidTo: current.idValidTo,
      education: current.education,
      school: current.school,
      major: current.major,
      introduction: current.introduction,
      department: current.department,
      notes: current.notes,
    } : emptyDraft());
    setCertDraft(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employeeId]);

  const employeeImages = useMemo(
    () => images.filter((image) => image.ownerType === 'employee' && image.ownerId === employeeId),
    [images, employeeId],
  );

  const setField = (key: keyof EmployeeDraft, value: string) => setDraft((current) => ({ ...current, [key]: value }));

  const handleSave = async () => {
    if (busy) return;
    setBusy('save');
    try {
      const input: ProfileInput = {
        name: draft.name.trim() || '未命名人员',
        department: draft.department,
        position: draft.position,
        phone: draft.phone,
        idNumber: draft.idNumber,
        professionalTitle: draft.professionalTitle,
        gender: draft.gender,
        education: draft.education,
        school: draft.school,
        major: draft.major,
        introduction: draft.introduction,
        idValidityMode: draft.idValidityMode,
        idValidFrom: draft.idValidFrom,
        idValidTo: draft.idValidTo,
        notes: draft.notes,
      };
      if (employee) {
        await updateProfile.mutateAsync({ id: employee.employeeId, input });
      } else {
        await createProfile.mutateAsync(input);
      }
      await onRefresh();
      showToast(employee ? '已保存员工档案' : '已新增员工；可再次编辑维护人员图片和证书', 'success');
      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存员工失败', 'error');
    } finally {
      setBusy('');
    }
  };

  const saveCert = async () => {
    if (!certDraft || !employee || busy) return;
    const certName = certDraft.certName.trim();
    if (!certName) {
      showToast('证书名称不能为空', 'info');
      return;
    }
    setBusy('cert');
    try {
      const input: CertificateInput = {
        certName,
        certType: certDraft.certType,
        expiryDate: certDraft.expiryDate || null,
        obtainedAt: certDraft.obtainedAt || null,
        notes: certDraft.notes,
        files: certDraft.files,
      };
      if (certDraft.id) {
        await updateCertificate.mutateAsync({ certId: certDraft.id, input });
      } else {
        await addCertificate.mutateAsync(input);
      }
      await onRefresh();
      setCertDraft(null);
      showToast(certDraft.id ? '已保存证书' : '已新增证书', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存证书失败', 'error');
    } finally {
      setBusy('');
    }
  };

  const removeCert = async (certId: string, certName: string) => {
    if (!employee || busy) return;
    if (!(await confirm({
      title: '删除证书',
      description: `确认删除证书「${certName}」及其文件？`,
      confirmText: '删除',
      danger: true,
    }))) return;
    setBusy('cert-delete');
    try {
      await deleteCertificate.mutateAsync(certId);
      await onRefresh();
      showToast('已删除证书', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除证书失败', 'error');
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <DialogContent
        open={open}
        onOpenChange={(next) => { if (!next && !busy) onClose(); }}
        title={isEdit ? '编辑员工' : '新增员工'}
        description="所有字段均为选填；保存后可在编辑弹窗中维护人员分类图片与证书。"
        size="lg"
        className="max-w-[960px]"
        footer={(
          <>
            <Button variant="outline" onClick={onClose} disabled={Boolean(busy)}>取消</Button>
            <Button onClick={() => void handleSave()} disabled={Boolean(busy)} loading={busy === 'save'}>
              {busy === 'save' ? '保存中…' : '保存员工'}
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-3 text-[13px] text-ink-secondary">
          <section className="flex flex-col gap-3">
            <h3 className="m-0 text-sm font-semibold text-ink">人员信息</h3>
            <div className="grid grid-cols-2 gap-3">
                <FormField label="姓名"><Input value={draft.name} onChange={(e) => setField('name', e.target.value)} /></FormField>
                <FormField label="身份证号"><Input value={draft.idNumber} onChange={(e) => setField('idNumber', e.target.value)} /></FormField>
                <FormField label="职务"><Input value={draft.position} onChange={(e) => setField('position', e.target.value)} /></FormField>
                <FormField label="职称"><Input value={draft.professionalTitle} onChange={(e) => setField('professionalTitle', e.target.value)} /></FormField>
                <FormField label="性别">
                  <Select value={draft.gender} onChange={(e) => setField('gender', e.target.value)}>
                    <option value="">未选择</option>
                    <option value="男">男</option>
                    <option value="女">女</option>
                  </Select>
                </FormField>
                <FormField label="联系电话"><Input type="tel" value={draft.phone} onChange={(e) => setField('phone', e.target.value)} /></FormField>
                <FormField label="所属部门"><Input value={draft.department} onChange={(e) => setField('department', e.target.value)} /></FormField>
                <FormField label="身份证有效期方式">
                  <Select
                    value={draft.idValidityMode}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDraft((current) => ({
                        ...current,
                        idValidityMode: next,
                        ...(next === 'range' ? {} : { idValidFrom: '', idValidTo: '' }),
                      }));
                    }}
                  >
                    <option value="">未设置</option>
                    <option value="range">日期范围</option>
                    <option value="long-term">长期</option>
                  </Select>
                </FormField>
                {draft.idValidityMode === 'range' ? (
                  <>
                    <FormField label="身份证有效期开始"><Input type="date" value={draft.idValidFrom} onChange={(e) => setField('idValidFrom', e.target.value)} /></FormField>
                    <FormField label="身份证有效期结束"><Input type="date" value={draft.idValidTo} onChange={(e) => setField('idValidTo', e.target.value)} /></FormField>
                  </>
                ) : null}
                <FormField label="学历"><Input value={draft.education} onChange={(e) => setField('education', e.target.value)} /></FormField>
                <FormField label="学校"><Input value={draft.school} onChange={(e) => setField('school', e.target.value)} /></FormField>
                <FormField label="专业"><Input value={draft.major} onChange={(e) => setField('major', e.target.value)} /></FormField>
                <FormField label="人员简介" wide><Textarea rows={4} className="min-h-[72px]" value={draft.introduction} onChange={(e) => setField('introduction', e.target.value)} /></FormField>
                <FormField label="备注" wide><Textarea rows={2} className="min-h-[72px]" value={draft.notes} onChange={(e) => setField('notes', e.target.value)} /></FormField>
            </div>
          </section>

          {employee ? (
            <>
              <section className="flex flex-col gap-3">
                <div>
                  <h3 className="m-0 text-sm font-semibold text-ink">人员证书</h3>
                  <Button variant="outline" onClick={() => setCertDraft(emptyCertDraft())} disabled={Boolean(busy)}>
                    新增证书
                  </Button>
                </div>
                {(employee.certificates || []).length ? (
                  <div className="overflow-x-auto rounded-lg border border-line">
                    <table className="w-full border-collapse text-[13px]">
                      <thead>
                        <tr>
                          <th className="border-b border-line bg-surface-subtle px-3 py-2 text-left text-xs font-medium text-ink-secondary">证书名称</th>
                          <th className="border-b border-line bg-surface-subtle px-3 py-2 text-left text-xs font-medium text-ink-secondary">类型</th>
                          <th className="border-b border-line bg-surface-subtle px-3 py-2 text-left text-xs font-medium text-ink-secondary">有效期至</th>
                          <th className="border-b border-line bg-surface-subtle px-3 py-2 text-left text-xs font-medium text-ink-secondary">文件</th>
                          <th className="border-b border-line bg-surface-subtle px-3 py-2 text-left text-xs font-medium text-ink-secondary">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(employee.certificates || []).map((cert) => (
                          <tr key={cert.id}>
                            <td className="border-b border-line px-3 py-2 tabular-nums text-ink"><strong className="font-medium">{cert.certName}</strong></td>
                            <td className="border-b border-line px-3 py-2 tabular-nums text-ink">{cert.certType || '—'}</td>
                            <td className="border-b border-line px-3 py-2 tabular-nums text-ink">{dateInput(cert.expiryDate) || '—'}</td>
                            <td className="border-b border-line px-3 py-2 tabular-nums text-ink">{cert.files?.length || 0} 个</td>
                            <td className="border-b border-line px-3 py-2">
                              <div className="flex items-center justify-end gap-2.5">
                                <button
                                  type="button"
                                  className={textAction}
                                  disabled={Boolean(busy)}
                                  onClick={() => setCertDraft({
                                    id: cert.id,
                                    certName: cert.certName,
                                    certType: cert.certType || '',
                                    expiryDate: dateInput(cert.expiryDate),
                                    obtainedAt: dateInput(cert.obtainedAt),
                                    notes: cert.notes || '',
                                    files: [],
                                  })}
                                >
                                  编辑
                                </button>
                                <button
                                  type="button"
                                  className={textActionDanger}
                                  disabled={Boolean(busy)}
                                  onClick={() => void removeCert(cert.id, cert.certName)}
                                >
                                  删除
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-[13px] text-ink-secondary">暂无人员证书，点击“新增证书”添加。</p>
                )}
                {certDraft ? (
                  <div className="flex flex-col gap-2.5 text-[13px] text-ink-secondary">
                    <div className="grid grid-cols-2 gap-3">
                      <FormField label="证书名称"><Input value={certDraft.certName} onChange={(e) => setCertDraft({ ...certDraft, certName: e.target.value })} /></FormField>
                      <FormField label="证书类型"><Input value={certDraft.certType} onChange={(e) => setCertDraft({ ...certDraft, certType: e.target.value })} /></FormField>
                      <FormField label="有效期至"><Input type="date" value={certDraft.expiryDate} onChange={(e) => setCertDraft({ ...certDraft, expiryDate: e.target.value })} /></FormField>
                      <FormField label="取得日期"><Input type="date" value={certDraft.obtainedAt} onChange={(e) => setCertDraft({ ...certDraft, obtainedAt: e.target.value })} /></FormField>
                      <FormField label="备注" wide><Textarea rows={2} className="min-h-[72px]" value={certDraft.notes} onChange={(e) => setCertDraft({ ...certDraft, notes: e.target.value })} /></FormField>
                      <FormField label="新增证书文件" wide hint="可选，支持图片/PDF/Word 等；原文件仍可在人员资质库详情中管理。">
                        <Input
                          type="file"
                          multiple
                          onChange={(e) => setCertDraft({ ...certDraft, files: Array.from(e.target.files || []) })}
                        />
                      </FormField>
                    </div>
                    <div className="flex flex-row items-center justify-end gap-2.5">
                      <Button variant="outline" onClick={() => setCertDraft(null)} disabled={Boolean(busy)}>取消</Button>
                      <Button loading={busy === 'cert'} onClick={() => void saveCert()} disabled={Boolean(busy)}>
                        {busy === 'cert' ? '保存中…' : '保存证书'}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </section>

              <section className="flex flex-col gap-3">
                <h3 className="m-0 text-sm font-semibold text-ink">人员资料图片</h3>
                <div className="flex flex-col gap-2.5 text-[13px] text-ink-secondary">
                  {EMPLOYEE_IMAGE_FIELDS.map((field) => (
                    <CredentialImageField
                      key={field.fieldKey}
                      title={field.title}
                      fieldKey={field.fieldKey}
                      images={employeeImages.filter((image) => image.fieldKey === field.fieldKey).sort((a, b) => a.sortOrder - b.sortOrder)}
                      disabled={Boolean(busy)}
                      onUpload={async (fieldKey, files) => {
                        setBusy(`upload:${fieldKey}`);
                        try {
                          onSnapshot(await addCredentialImages('employee', employee.employeeId, fieldKey, files));
                        } finally {
                          setBusy('');
                        }
                      }}
                      onDelete={async (image) => {
                        setBusy(`delete:${image.imageId}`);
                        try {
                          onSnapshot(await deleteCredentialImage(image.imageId));
                          showToast('已删除图片', 'success');
                        } catch (error) {
                          showToast(error instanceof Error ? error.message : '删除图片失败', 'error');
                        } finally {
                          setBusy('');
                        }
                      }}
                      onRename={async (image, customName) => {
                        try {
                          onSnapshot(await updateCredentialImage(image.imageId, { customName }));
                        } catch (error) {
                          showToast(error instanceof Error ? error.message : '重命名失败', 'error');
                        }
                      }}
                    />
                  ))}
                </div>
              </section>
            </>
          ) : (
            <p className="text-[13px] text-ink-secondary">保存员工后，可在“编辑员工”中上传人员分类图片并维护人员证书。</p>
          )}
        </div>
      </DialogContent>
      {confirmDialog}
    </>
  );
}

export default CredentialEmployeeDialog;
