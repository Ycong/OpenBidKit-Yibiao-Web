// 员工档案编辑弹窗：人员详情 + 人员分类图片 + 人员证书（保留 Web 一人多证能力）。
import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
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
    <label className={`credential-form-field${wide ? ' is-wide' : ''}`}>
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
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
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="credential-dialog is-wide" aria-describedby={undefined}>
          <header className="credential-dialog-head">
            <div>
              <Dialog.Title>{isEdit ? '编辑员工' : '新增员工'}</Dialog.Title>
              <Dialog.Description>所有字段均为选填；保存后可在编辑弹窗中维护人员分类图片与证书。</Dialog.Description>
            </div>
            <Dialog.Close className="detail-help-close" type="button" aria-label="关闭" disabled={Boolean(busy)}>×</Dialog.Close>
          </header>
          <div className="credential-dialog-body credential-dialog-scroll">
            <section className="credential-editor-section">
              <h3>人员信息</h3>
              <div className="credential-form-grid">
                <FormField label="姓名"><input value={draft.name} onChange={(e) => setField('name', e.target.value)} /></FormField>
                <FormField label="身份证号"><input value={draft.idNumber} onChange={(e) => setField('idNumber', e.target.value)} /></FormField>
                <FormField label="职务"><input value={draft.position} onChange={(e) => setField('position', e.target.value)} /></FormField>
                <FormField label="职称"><input value={draft.professionalTitle} onChange={(e) => setField('professionalTitle', e.target.value)} /></FormField>
                <FormField label="性别">
                  <select value={draft.gender} onChange={(e) => setField('gender', e.target.value)}>
                    <option value="">未选择</option>
                    <option value="男">男</option>
                    <option value="女">女</option>
                  </select>
                </FormField>
                <FormField label="联系电话"><input type="tel" value={draft.phone} onChange={(e) => setField('phone', e.target.value)} /></FormField>
                <FormField label="所属部门"><input value={draft.department} onChange={(e) => setField('department', e.target.value)} /></FormField>
                <FormField label="身份证有效期方式">
                  <select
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
                  </select>
                </FormField>
                {draft.idValidityMode === 'range' ? (
                  <>
                    <FormField label="身份证有效期开始"><input type="date" value={draft.idValidFrom} onChange={(e) => setField('idValidFrom', e.target.value)} /></FormField>
                    <FormField label="身份证有效期结束"><input type="date" value={draft.idValidTo} onChange={(e) => setField('idValidTo', e.target.value)} /></FormField>
                  </>
                ) : null}
                <FormField label="学历"><input value={draft.education} onChange={(e) => setField('education', e.target.value)} /></FormField>
                <FormField label="学校"><input value={draft.school} onChange={(e) => setField('school', e.target.value)} /></FormField>
                <FormField label="专业"><input value={draft.major} onChange={(e) => setField('major', e.target.value)} /></FormField>
                <FormField label="人员简介" wide><textarea rows={4} value={draft.introduction} onChange={(e) => setField('introduction', e.target.value)} /></FormField>
                <FormField label="备注" wide><textarea rows={2} value={draft.notes} onChange={(e) => setField('notes', e.target.value)} /></FormField>
              </div>
            </section>

            {employee ? (
              <>
                <section className="credential-editor-section">
                  <div className="credential-subhead">
                    <h3>人员证书</h3>
                    <button type="button" className="secondary-action" onClick={() => setCertDraft(emptyCertDraft())} disabled={Boolean(busy)}>
                      新增证书
                    </button>
                  </div>
                  {(employee.certificates || []).length ? (
                    <div className="credential-table-wrap">
                      <table className="credential-table">
                        <thead>
                          <tr><th>证书名称</th><th>类型</th><th>有效期至</th><th>文件</th><th>操作</th></tr>
                        </thead>
                        <tbody>
                          {(employee.certificates || []).map((cert) => (
                            <tr key={cert.id}>
                              <td><strong>{cert.certName}</strong></td>
                              <td>{cert.certType || '—'}</td>
                              <td>{dateInput(cert.expiryDate) || '—'}</td>
                              <td>{cert.files?.length || 0} 个</td>
                              <td className="credential-table-actions">
                                <button
                                  type="button"
                                  className="text-button"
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
                                  className="text-button is-danger"
                                  disabled={Boolean(busy)}
                                  onClick={() => void removeCert(cert.id, cert.certName)}
                                >
                                  删除
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="credential-inline-empty">暂无人员证书，点击“新增证书”添加。</p>
                  )}
                  {certDraft ? (
                    <div className="credential-cert-form">
                      <div className="credential-form-grid">
                        <FormField label="证书名称"><input value={certDraft.certName} onChange={(e) => setCertDraft({ ...certDraft, certName: e.target.value })} /></FormField>
                        <FormField label="证书类型"><input value={certDraft.certType} onChange={(e) => setCertDraft({ ...certDraft, certType: e.target.value })} /></FormField>
                        <FormField label="有效期至"><input type="date" value={certDraft.expiryDate} onChange={(e) => setCertDraft({ ...certDraft, expiryDate: e.target.value })} /></FormField>
                        <FormField label="取得日期"><input type="date" value={certDraft.obtainedAt} onChange={(e) => setCertDraft({ ...certDraft, obtainedAt: e.target.value })} /></FormField>
                        <FormField label="备注" wide><textarea rows={2} value={certDraft.notes} onChange={(e) => setCertDraft({ ...certDraft, notes: e.target.value })} /></FormField>
                        <FormField label="新增证书文件" wide hint="可选，支持图片/PDF/Word 等；原文件仍可在人员资质库详情中管理。">
                          <input
                            type="file"
                            multiple
                            onChange={(e) => setCertDraft({ ...certDraft, files: Array.from(e.target.files || []) })}
                          />
                        </FormField>
                      </div>
                      <div className="credential-cert-form-actions">
                        <button type="button" className="secondary-action" onClick={() => setCertDraft(null)} disabled={Boolean(busy)}>取消</button>
                        <button type="button" className="primary-action" onClick={() => void saveCert()} disabled={Boolean(busy)}>
                          {busy === 'cert' ? '保存中…' : '保存证书'}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </section>

                <section className="credential-editor-section">
                  <h3>人员资料图片</h3>
                  <div className="credential-panel-stack">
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
              <p className="credential-inline-empty">保存员工后，可在“编辑员工”中上传人员分类图片并维护人员证书。</p>
            )}
          </div>
          <footer className="credential-dialog-actions">
            <button type="button" className="secondary-action" onClick={onClose} disabled={Boolean(busy)}>取消</button>
            <button type="button" className="primary-action" onClick={() => void handleSave()} disabled={Boolean(busy)}>
              {busy === 'save' ? '保存中…' : '保存员工'}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {confirmDialog}
    </>
  );
}

export default CredentialEmployeeDialog;
