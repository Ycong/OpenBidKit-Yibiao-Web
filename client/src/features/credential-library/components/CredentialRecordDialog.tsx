// 资信库记录编辑弹窗：其他证书 / 项目业绩 / 其他资料。
import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState, type ReactNode } from 'react';
import { useToast } from '../../../shared/ui';
import {
  saveCredentialCertificate,
  saveCredentialOtherMaterial,
  saveCredentialProject,
} from '../api/credentialLibrary';
import type {
  CredentialCertificate,
  CredentialOtherMaterial,
  CredentialProject,
  CredentialSnapshot,
} from '../types';

export type CredentialRecordDialogType = 'certificate' | 'project' | 'other';

interface CredentialRecordDialogProps {
  open: boolean;
  type: CredentialRecordDialogType;
  record: CredentialCertificate | CredentialProject | CredentialOtherMaterial | null;
  onClose: () => void;
  onSnapshot: (snapshot: CredentialSnapshot) => void;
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

function titleOf(type: CredentialRecordDialogType): string {
  if (type === 'certificate') return '证书';
  if (type === 'project') return '业绩';
  return '资料';
}

function CredentialRecordDialog({ open, type, record, onClose, onSnapshot }: CredentialRecordDialogProps) {
  const { showToast } = useToast();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft({ ...(record as unknown as Record<string, string> | null) });
  }, [open, record]);

  const setField = (key: string, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const isEdit = Boolean(record);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      let snapshot: CredentialSnapshot;
      if (type === 'certificate') {
        snapshot = await saveCredentialCertificate({
          certificateId: draft.certificateId || undefined,
          name: draft.name || '',
          number: draft.number || '',
          validityMode: (draft.validityMode === 'range' || draft.validityMode === 'long-term' ? draft.validityMode : ''),
          validFrom: draft.validFrom || '',
          validTo: draft.validTo || '',
          notes: draft.notes || '',
        });
      } else if (type === 'project') {
        snapshot = await saveCredentialProject({
          projectId: draft.projectId || undefined,
          projectName: draft.projectName || '',
          projectNumber: draft.projectNumber || '',
          customerName: draft.customerName || '',
          projectType: (draft.projectType === 'service' || draft.projectType === 'goods' || draft.projectType === 'construction'
            ? draft.projectType : ''),
          projectManager: draft.projectManager || '',
          contractAmount: draft.contractAmount || '',
          startDate: draft.startDate || '',
          endDate: draft.endDate || '',
          projectStatus: draft.projectStatus || '',
          introduction: draft.introduction || '',
        });
      } else {
        snapshot = await saveCredentialOtherMaterial({
          materialId: draft.materialId || undefined,
          name: draft.name || '',
          note: draft.note || '',
        });
      }
      onSnapshot(snapshot);
      showToast(`已${isEdit ? '保存' : '新增'}${titleOf(type)}`, 'success');
      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : `保存${titleOf(type)}失败`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const validityMode = draft.validityMode || '';

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="credential-dialog" aria-describedby={undefined}>
          <header className="credential-dialog-head">
            <div>
              <Dialog.Title>{isEdit ? '编辑' : '新增'}{titleOf(type)}</Dialog.Title>
              <Dialog.Description>所有字段均为选填；保存后可继续维护证书、业绩或资料的分类图片。</Dialog.Description>
            </div>
            <Dialog.Close className="detail-help-close" type="button" aria-label="关闭" disabled={saving}>×</Dialog.Close>
          </header>
          <div className="credential-dialog-body">
            {type === 'certificate' ? (
              <div className="credential-form-grid">
                <FormField label="名称"><input value={draft.name || ''} onChange={(e) => setField('name', e.target.value)} /></FormField>
                <FormField label="编号"><input value={draft.number || ''} onChange={(e) => setField('number', e.target.value)} /></FormField>
                <FormField label="有效期方式">
                  <select
                    value={validityMode}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDraft((current) => ({
                        ...current,
                        validityMode: next,
                        ...(next === 'range' ? {} : { validFrom: '', validTo: '' }),
                      }));
                    }}
                  >
                    <option value="">未设置</option>
                    <option value="range">日期范围</option>
                    <option value="long-term">长期</option>
                  </select>
                </FormField>
                {validityMode === 'range' ? (
                  <>
                    <FormField label="有效期开始"><input type="date" value={draft.validFrom || ''} onChange={(e) => setField('validFrom', e.target.value)} /></FormField>
                    <FormField label="有效期结束"><input type="date" value={draft.validTo || ''} onChange={(e) => setField('validTo', e.target.value)} /></FormField>
                  </>
                ) : null}
                <FormField label="备注" wide><textarea rows={3} value={draft.notes || ''} onChange={(e) => setField('notes', e.target.value)} /></FormField>
              </div>
            ) : null}
            {type === 'project' ? (
              <div className="credential-form-grid">
                <FormField label="项目名称"><input value={draft.projectName || ''} onChange={(e) => setField('projectName', e.target.value)} /></FormField>
                <FormField label="项目编号"><input value={draft.projectNumber || ''} onChange={(e) => setField('projectNumber', e.target.value)} /></FormField>
                <FormField label="客户名称"><input value={draft.customerName || ''} onChange={(e) => setField('customerName', e.target.value)} /></FormField>
                <FormField label="项目类型">
                  <select value={draft.projectType || ''} onChange={(e) => setField('projectType', e.target.value)}>
                    <option value="">未选择</option>
                    <option value="service">服务</option>
                    <option value="goods">货物</option>
                    <option value="construction">工程</option>
                  </select>
                </FormField>
                <FormField label="项目负责人"><input value={draft.projectManager || ''} onChange={(e) => setField('projectManager', e.target.value)} /></FormField>
                <FormField label="合同金额"><input value={draft.contractAmount || ''} placeholder="如：128.6万元" onChange={(e) => setField('contractAmount', e.target.value)} /></FormField>
                <FormField label="开始日期"><input type="date" value={draft.startDate || ''} onChange={(e) => setField('startDate', e.target.value)} /></FormField>
                <FormField label="结束日期"><input type="date" value={draft.endDate || ''} onChange={(e) => setField('endDate', e.target.value)} /></FormField>
                <FormField label="项目状态"><input value={draft.projectStatus || ''} onChange={(e) => setField('projectStatus', e.target.value)} /></FormField>
                <FormField label="项目介绍" wide><textarea rows={5} value={draft.introduction || ''} onChange={(e) => setField('introduction', e.target.value)} /></FormField>
              </div>
            ) : null}
            {type === 'other' ? (
              <div className="credential-form-grid">
                <FormField label="资料名称"><input value={draft.name || ''} onChange={(e) => setField('name', e.target.value)} /></FormField>
                <FormField label="备注" wide><textarea rows={4} value={draft.note || ''} onChange={(e) => setField('note', e.target.value)} /></FormField>
              </div>
            ) : null}
          </div>
          <footer className="credential-dialog-actions">
            <button type="button" className="secondary-action" onClick={onClose} disabled={saving}>取消</button>
            <button type="button" className="primary-action" onClick={() => void handleSave()} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default CredentialRecordDialog;
