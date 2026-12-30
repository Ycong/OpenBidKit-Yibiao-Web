// 人员资质库页：人员档案表格（一人多证）。搜索 + 到期筛选 + 右侧详情/编辑 Drawer。
import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  usePersonnelProfiles,
  useDeleteProfile,
  type ExpiryFilter,
  type PersonnelProfile,
} from '../api/personnel';
import { useToast } from '../../../shared/ui';
import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  EmptyState,
  Input,
  PageHeader,
  Tabs,
  type DataTableColumn,
} from '../../../shared/ui/primitives';
import { pageShell, textAction, textActionDanger, toolbarBar } from '../../../shared/ui/patterns';
import PersonnelProfileEditor from '../components/PersonnelProfileEditor';
import PersonnelProfileDetail from '../components/PersonnelProfileDetail';

function initial(name: string): string {
  const t = name.trim();
  return t ? t.slice(0, 1).toUpperCase() : '?';
}

function PersonnelLibraryPage() {
  const { showToast } = useToast();
  const [q, setQ] = useState('');
  const [expiry, setExpiry] = useState<ExpiryFilter | undefined>(undefined);
  const { data, isLoading } = usePersonnelProfiles({ q, expiry });
  const deleteMut = useDeleteProfile();

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<PersonnelProfile | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PersonnelProfile | null>(null);

  const counts = data?.counts ?? { expiring: 0, expired: 0 };
  const profiles = data?.profiles ?? [];

  const tabs = useMemo(
    () => [
      { id: 'all', label: '全部' },
      { id: 'expiring', label: '临期 ≤30 天', count: counts.expiring },
      { id: 'expired', label: '已到期', count: counts.expired },
    ],
    [counts],
  );

  const handleNew = () => {
    setEditing(null);
    setEditorOpen(true);
  };
  const handleEdit = (profile: PersonnelProfile) => {
    setEditing(profile);
    setEditorOpen(true);
  };
  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await deleteMut.mutateAsync(deleting.id);
      showToast('已删除人员', 'success');
      setDeleting(null);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const columns: DataTableColumn<PersonnelProfile>[] = [
    {
      key: 'name',
      header: '姓名',
      render: (p) => (
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-subtle text-xs font-semibold text-brand">
            {initial(p.name)}
          </span>
          <div className="min-w-0">
            <div className="truncate font-medium text-ink" title={p.name}>{p.name}</div>
            {p.tags.length > 0 && (
              <div className="mt-0.5 flex flex-wrap gap-1">
                {p.tags.map((t) => <Badge key={t} tone="neutral">{t}</Badge>)}
              </div>
            )}
          </div>
        </div>
      ),
    },
    { key: 'department', header: '部门', render: (p) => p.department || '—' },
    { key: 'position', header: '岗位', render: (p) => p.position || '—' },
    { key: 'phone', header: '电话', render: (p) => p.phone || '—' },
    { key: 'certCount', header: '证书', render: (p) => <span className="tabular-nums">{p.certCount} 本</span> },
    {
      key: 'expiry',
      header: '到期提醒',
      render: (p) => p.expiringCount === 0 && p.expiredCount === 0 ? (
        <span className="text-ink-muted">—</span>
      ) : (
        <span className="flex flex-wrap gap-1">
          {p.expiringCount > 0 && <Badge tone="warning">临期 {p.expiringCount}</Badge>}
          {p.expiredCount > 0 && <Badge tone="danger">过期 {p.expiredCount}</Badge>}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      render: (p) => (
        <div className="flex items-center justify-end gap-3" onClick={(e) => e.stopPropagation()}>
          <button type="button" className={textAction} onClick={() => handleEdit(p)}>编辑</button>
          <button type="button" className={textActionDanger} onClick={() => setDeleting(p)}>删除</button>
        </div>
      ),
    },
  ];

  return (
    <div className={pageShell}>
      <PageHeader
        title="人员资质库"
        subtitle="按人管理其资质证书，每本证书独立到期提醒。"
        actions={(
          <Button onClick={handleNew}>
            <Plus className="h-4 w-4" />
            新增人员
          </Button>
        )}
      />

      <div className={toolbarBar}>
        <Input
          type="search"
          className="max-w-xs"
          placeholder="搜索姓名、部门、岗位或证书"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="搜索人员"
        />
        <Tabs
          variant="segmented"
          items={tabs}
          value={expiry ?? 'all'}
          onChange={(value) => setExpiry(value === 'all' ? undefined : value as ExpiryFilter)}
          ariaLabel="到期筛选"
        />
        <span className="ml-auto text-xs tabular-nums text-ink-muted">共 {profiles.length} 人</span>
      </div>

      <DataTable
        columns={columns}
        rows={profiles}
        rowKey={(p) => p.id}
        loading={isLoading}
        onRowClick={(p) => setDetailId(p.id)}
        empty={<EmptyState title={q || expiry ? '无匹配人员' : '暂无人员'} description={q || expiry ? '请调整搜索关键词或到期筛选条件。' : '点击右上角「新增人员」建档。'} />}
        ariaLabel="人员资质列表"
      />

      <PersonnelProfileEditor
        open={editorOpen}
        profile={editing}
        onClose={() => setEditorOpen(false)}
      />
      <PersonnelProfileDetail
        profileId={detailId}
        onClose={() => setDetailId(null)}
        onEditProfile={(p) => { setDetailId(null); handleEdit(p); }}
        onDeleteProfile={(p) => { setDetailId(null); setDeleting(p); }}
      />
      <ConfirmDialog
        open={!!deleting}
        title="删除人员"
        description={`确认删除「${deleting?.name ?? ''}」？其全部证书及文件将被清除，此操作不可撤销。`}
        confirmText="删除"
        danger
        busy={deleteMut.isPending}
        onConfirm={() => void handleDelete()}
        onCancel={() => { if (!deleteMut.isPending) setDeleting(null); }}
      />
    </div>
  );
}

export default PersonnelLibraryPage;
