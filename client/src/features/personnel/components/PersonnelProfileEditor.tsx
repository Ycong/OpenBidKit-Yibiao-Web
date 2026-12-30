// 人员档案编辑器（新增/编辑）：姓名/部门/岗位/电话/备注/标签。右侧 Drawer 编辑。
import { useEffect, useState } from 'react';
import { useCreateProfile, useUpdateProfile, type PersonnelProfile } from '../api/personnel';
import { useToast } from '../../../shared/ui';
import { Button, Drawer, Field, Input, Textarea } from '../../../shared/ui/primitives';
import { drawerBody, drawerFooter } from '../../../shared/ui/patterns';

interface PersonnelProfileEditorProps {
  open: boolean;
  profile: PersonnelProfile | null; // null = 新建
  onClose: () => void;
}

function PersonnelProfileEditor({ open, profile, onClose }: PersonnelProfileEditorProps) {
  const { showToast } = useToast();
  const createMut = useCreateProfile();
  const updateMut = useUpdateProfile();

  const [name, setName] = useState('');
  const [department, setDepartment] = useState('');
  const [position, setPosition] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [tags, setTags] = useState('');

  useEffect(() => {
    if (!open) return;
    setName(profile?.name ?? '');
    setDepartment(profile?.department ?? '');
    setPosition(profile?.position ?? '');
    setPhone(profile?.phone ?? '');
    setNotes(profile?.notes ?? '');
    setTags((profile?.tags ?? []).join(', '));
  }, [open, profile]);

  const isEdit = !!profile;
  const saving = createMut.isPending || updateMut.isPending;

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      showToast('姓名不能为空', 'error');
      return;
    }
    const tagList = tags.split(',').map((t) => t.trim()).filter(Boolean);
    try {
      if (isEdit && profile) {
        await updateMut.mutateAsync({
          id: profile.id,
          input: { name: trimmed, department, position, phone, notes, tags: tagList },
        });
        showToast('已保存修改', 'success');
      } else {
        await createMut.mutateAsync({ name: trimmed, department, position, phone, notes, tags: tagList });
        showToast('已新增人员', 'success');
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
      title={isEdit ? '编辑人员' : '新增人员'}
      description="维护人员基本信息与标签。"
      footer={(
        <div className={drawerFooter}>
          <Button variant="outline" disabled={saving} onClick={onClose}>取消</Button>
          <Button loading={saving} onClick={() => void handleSave()}>保存</Button>
        </div>
      )}
    >
      <div className={drawerBody}>
        <Field label="姓名" required htmlFor="personnel-name">
          <Input id="personnel-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：张三" autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="部门" htmlFor="personnel-department">
            <Input id="personnel-department" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="如：技术部" />
          </Field>
          <Field label="岗位" htmlFor="personnel-position">
            <Input id="personnel-position" value={position} onChange={(e) => setPosition(e.target.value)} placeholder="如：项目经理" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="联系电话" htmlFor="personnel-phone">
            <Input id="personnel-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="可选" />
          </Field>
          <Field label="标签" hint="逗号分隔" htmlFor="personnel-tags">
            <Input id="personnel-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="逗号分隔" />
          </Field>
        </div>
        <Field label="备注" htmlFor="personnel-notes">
          <Textarea id="personnel-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="可选" />
        </Field>
      </div>
    </Drawer>
  );
}

export default PersonnelProfileEditor;
