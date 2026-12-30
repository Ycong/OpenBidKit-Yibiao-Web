// 资产/资质条目编辑器（新增/编辑）：名称/备注/到期日/标签/多文件。右侧 Drawer 编辑。
import { useEffect, useState } from 'react';
import {
  useCreateAssetItem,
  useUpdateAssetItem,
  type AssetLibraryId,
  type AssetItem,
  type AssetFileMeta,
} from '../api/assetLibrary';
import { useToast } from '../../../shared/ui';
import { Button, Drawer, Field, Input, Textarea } from '../../../shared/ui/primitives';
import { drawerBody, drawerFooter, fieldGroup, fieldLabel, textAction, textActionDanger } from '../../../shared/ui/patterns';
import FileDropField from './FileDropField';

interface AssetItemEditorProps {
  open: boolean;
  library: AssetLibraryId;
  item: AssetItem | null; // null = 新建
  onClose: () => void;
}

interface ExistingFile extends AssetFileMeta {
  /** 标记本次编辑中被移除的旧文件，保存时不提交其 id。 */
  removed?: boolean;
}

const ACCEPT = 'image/*,application/pdf,.doc,.docx,.xls,.xlsx,.txt,.md';

function toDateInput(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '';
}

function AssetItemEditor({ open, library, item, onClose }: AssetItemEditorProps) {
  const { showToast } = useToast();
  const createMut = useCreateAssetItem(library);
  const updateMut = useUpdateAssetItem(library);

  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [tags, setTags] = useState('');
  const [existingFiles, setExistingFiles] = useState<ExistingFile[]>([]);
  const [newFiles, setNewFiles] = useState<File[]>([]);

  // 每次打开时按 item 重置表单（新建清空，编辑回填）。
  useEffect(() => {
    if (!open) return;
    setName(item?.name ?? '');
    setNotes(item?.notes ?? '');
    setExpiryDate(toDateInput(item?.expiryDate));
    setTags((item?.tags ?? []).join(', '));
    setExistingFiles((item?.files ?? []).map((f) => ({ ...f, removed: false })));
    setNewFiles([]);
  }, [open, item]);

  const isEdit = !!item;
  const saving = createMut.isPending || updateMut.isPending;

  const handlePick = (files: FileList | null) => {
    if (!files || !files.length) return;
    setNewFiles((prev) => [...prev, ...Array.from(files)]);
  };

  const removeExisting = (fileId: string) => {
    setExistingFiles((prev) => prev.map((f) => (f.fileId === fileId ? { ...f, removed: !f.removed } : f)));
  };

  const removeNew = (idx: number) => setNewFiles((prev) => prev.filter((_, i) => i !== idx));

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      showToast('名称不能为空', 'error');
      return;
    }
    const tagList = tags.split(',').map((t) => t.trim()).filter(Boolean);
    try {
      if (isEdit && item) {
        const removeFileIds = existingFiles.filter((f) => f.removed).map((f) => f.fileId);
        await updateMut.mutateAsync({
          id: item.id,
          input: {
            name: trimmed,
            notes,
            expiryDate: expiryDate || null,
            tags: tagList,
            files: newFiles,
            removeFileIds,
          },
        });
        showToast('已保存修改', 'success');
      } else {
        await createMut.mutateAsync({
          name: trimmed,
          notes,
          expiryDate: expiryDate || null,
          tags: tagList,
          files: newFiles,
        });
        showToast('已新增条目', 'success');
      }
      onClose();
    } catch (err) {
      showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => { if (!next && !saving) onClose(); }}
      title={isEdit ? '编辑条目' : '新增条目'}
      description="维护条目名称、有效期、标签及证明材料文件。"
      footer={(
        <div className={drawerFooter}>
          <Button variant="outline" disabled={saving} onClick={onClose}>取消</Button>
          <Button loading={saving} onClick={() => void handleSave()}>保存</Button>
        </div>
      )}
    >
      <div className={drawerBody}>
        <Field label="名称" required htmlFor="asset-item-name">
          <Input
            id="asset-item-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如：xxx 软件著作权登记书"
            autoFocus
          />
        </Field>

        <Field label="备注" htmlFor="asset-item-notes">
          <Textarea
            id="asset-item-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            placeholder="可选：用途、适用范围、说明等"
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="到期日期" htmlFor="asset-item-expiry">
            <Input
              id="asset-item-expiry"
              type="date"
              value={expiryDate}
              onChange={(e) => setExpiryDate(e.target.value)}
            />
          </Field>
          <Field label="标签" hint="逗号分隔" htmlFor="asset-item-tags">
            <Input
              id="asset-item-tags"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="如：软著, 平台"
            />
          </Field>
        </div>

        <div className={fieldGroup}>
          <span className={fieldLabel}>文件</span>
          <FileDropField accept={ACCEPT} onPick={(files) => handlePick(files)} />

          {(existingFiles.some((f) => !f.removed) || newFiles.length > 0) && (
            <ul className="divide-y divide-line rounded-md border border-line bg-surface">
              {existingFiles.map((f) => (
                <li key={f.fileId} className={`flex items-center justify-between gap-2 px-3 py-2 text-[13px] ${f.removed ? 'opacity-50' : ''}`}>
                  <span className="min-w-0 truncate text-ink" title={f.originalName}>{f.originalName}</span>
                  <button type="button" className={textAction} onClick={() => removeExisting(f.fileId)}>
                    {f.removed ? '撤销' : '移除'}
                  </button>
                </li>
              ))}
              {newFiles.map((f, idx) => (
                <li key={`${f.name}-${idx}`} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                  <span className="min-w-0 truncate text-ink" title={f.name}>{f.name}</span>
                  <button type="button" className={textActionDanger} onClick={() => removeNew(idx)}>移除</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Drawer>
  );
}

export default AssetItemEditor;
