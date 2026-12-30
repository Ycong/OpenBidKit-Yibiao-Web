// 仪表盘：项目工作台（KPI 统计 + 项目 DataTable + 资质到期预警侧栏）。
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderKanban, ListChecks, ShieldAlert, TrendingUp } from 'lucide-react';
import { fetchProjectStats, deleteProject, updateProject, type Project } from '../../../shared/api/projects';
import { useProject } from '../../../app/ProjectContext';
import { useAuth } from '../../../shared/api/auth';
import { useToast } from '../../../shared/ui';
import {
  Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, DataTable,
  EmptyState, Input, PageHeader, Tabs,
} from '../../../shared/ui/primitives';
import type { DataTableColumn } from '../../../shared/ui/primitives';
import CreateProjectModal from '../../../components/CreateProjectModal';
import BlockCreateProjectDialog from '../../../components/BlockCreateProjectDialog';
import AssetExpiryWidget from '../components/AssetExpiryWidget';
import type { SectionId } from '../../../shared/types/navigation';

interface DashboardPageProps {
  onSectionChange: (section: SectionId, params?: { projectId?: string | number }) => void;
}

const STATUS_META: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' }> = {
  draft: { label: '草稿', tone: 'neutral' },
  active: { label: '进行中', tone: 'info' },
  submitted: { label: '已提交', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
};

function formatDate(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function DashboardPage({ onSectionChange }: DashboardPageProps) {
  const { projects, activeProjectId, switchTo, createAndSwitch } = useProject();
  const { user } = useAuth();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const { data: stats } = useQuery({ queryKey: ['projects', 'stats'], queryFn: fetchProjectStats });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showCreate, setShowCreate] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [blockProject, setBlockProject] = useState<Project | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState('');
  const [expiringCount, setExpiringCount] = useState(0);

  const filtered = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!kw) return true;
      return p.name.toLowerCase().includes(kw) || p.projectCode.toLowerCase().includes(kw);
    });
  }, [projects, search, statusFilter]);

  const handleOpen = async (p: Project) => {
    try {
      await switchTo(p.id);
      onSectionChange(p.isComplete ? 'project-summary' : 'technical-plan', { projectId: p.id });
    } catch (err) {
      showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const firstIncomplete = () => [...projects]
    .filter((p) => p.isComplete === false)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0] ?? null;

  const handleNewClick = () => {
    if (user?.role !== 'admin') {
      const incomplete = firstIncomplete();
      if (incomplete) {
        setBlockProject(incomplete);
        return;
      }
    }
    setShowCreate(true);
  };

  const handleBlockContinue = async () => {
    if (!blockProject) return;
    try {
      await switchTo(blockProject.id);
      setBlockProject(null);
      onSectionChange('technical-plan', { projectId: blockProject.id });
    } catch (err) {
      showToast(`切换失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  const handleBlockDelete = async () => {
    if (!blockProject) return;
    setBlockBusy(true);
    try {
      await deleteProject(blockProject.id);
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      setBlockProject(null);
      showToast('已删除未完成项目，可继续新建', 'success');
      setShowCreate(true);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBlockBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteProject(deleteTarget.id);
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      showToast('项目已删除', 'success');
      setDeleteTarget(null);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setDeleting(false);
    }
  };

  const commitRename = async (p: Project) => {
    const trimmed = editingName.trim();
    if (!trimmed) {
      showToast('项目名称不能为空', 'error');
      setEditingId(null);
      setEditingName('');
      return;
    }
    if (trimmed === p.name) {
      setEditingId(null);
      setEditingName('');
      return;
    }
    try {
      await updateProject(p.id, { name: trimmed });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
      showToast('项目名称已更新', 'success');
    } catch (err) {
      showToast(`重命名失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setEditingId(null);
      setEditingName('');
    }
  };

  const columns: DataTableColumn<Project>[] = [
    {
      key: 'code',
      header: '编号',
      width: '140px',
      className: 'whitespace-nowrap',
      render: (p) => <code className="text-xs text-ink-secondary">{p.projectCode}</code>,
    },
    {
      key: 'name',
      header: '项目名称',
      render: (p) => (
        <div className="min-w-0">
          {editingId === p.id ? (
            <Input
              compact
              value={editingName}
              autoFocus
              onChange={(e) => setEditingName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); void commitRename(p); }
                else if (e.key === 'Escape') { e.preventDefault(); setEditingId(null); setEditingName(''); }
              }}
              onBlur={() => void commitRename(p)}
            />
          ) : (
            <div className="flex items-center gap-1.5">
              <strong
                className="truncate font-medium text-ink"
                onDoubleClick={() => { setEditingId(p.id); setEditingName(p.name); }}
                title="双击编辑"
              >
                {p.name}
              </strong>
              {p.id === activeProjectId ? <Badge tone="brand" className="px-1.5 py-0 text-[11px]">当前</Badge> : null}
            </div>
          )}
          {p.description ? <small className="block truncate text-xs text-ink-muted">{p.description}</small> : null}
        </div>
      ),
    },
    { key: 'owner', header: '创建人', width: '100px', className: 'whitespace-nowrap', render: (p) => p.ownerName || '—' },
    {
      key: 'status',
      header: '状态',
      width: '100px',
      render: (p) => {
        const meta = STATUS_META[p.status] ?? STATUS_META.draft;
        return <Badge tone={meta.tone}>{meta.label}</Badge>;
      },
    },
    {
      key: 'progress',
      header: '进度',
      width: '130px',
      render: (p) => (
        <div className="flex items-center gap-2">
          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-subtle">
            <div className="h-full rounded-full bg-brand" style={{ width: `${p.progress ?? 0}%` }} />
          </div>
          <span className="text-xs text-ink-secondary tabular-nums">{p.progress ?? 0}%</span>
        </div>
      ),
    },
    { key: 'updated', header: '更新时间', width: '115px', className: 'whitespace-nowrap', render: (p) => <span className="text-xs text-ink-secondary">{formatDate(p.updatedAt)}</span> },
    {
      key: 'actions',
      header: '操作',
      width: '110px',
      align: 'right',
      render: (p) => (
        <div className="flex items-center justify-end gap-1">
          <Button variant="ghost" size="sm" onClick={() => void handleOpen(p)}>查看</Button>
          <Button variant="ghost" size="sm" className="text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)]" onClick={() => setDeleteTarget(p)}>
            删除
          </Button>
        </div>
      ),
    },
  ];

  const kpis = [
    { label: '项目总数', value: stats?.total ?? projects.length, hint: '全部项目', icon: FolderKanban },
    { label: '进行中项目', value: projects.filter((p) => p.status === 'active').length, hint: '正在编制中', icon: TrendingUp },
    { label: '已完成项目', value: projects.filter((p) => p.status === 'completed' || p.isComplete).length, hint: '已走通全流程', icon: ListChecks },
    { label: '资质到期预警', value: expiringCount, hint: '30 天内到期或已过期', icon: ShieldAlert, alert: expiringCount > 0 },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="项目工作台"
        subtitle="查看全部项目、运行中的生成任务与完成进度，新建或进入项目工作区。"
        actions={<Button onClick={handleNewClick}>+ 新建项目</Button>}
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {kpis.map(({ label, value, hint, icon: Icon, alert }) => (
          <Card key={label} className="p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary">{label}</span>
              <Icon className={`h-4 w-4 ${alert ? 'text-[var(--status-warning)]' : 'text-ink-muted'}`} aria-hidden="true" />
            </div>
            <div className={`mt-2 text-2xl font-semibold leading-8 tabular-nums ${alert ? 'text-[var(--status-warning)]' : 'text-ink'}`}>
              {value}
            </div>
            <span className="text-xs text-ink-muted">{hint}</span>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-4 xl:col-span-9">
          <Card>
            <CardHeader title="项目列表" subtitle={`共 ${filtered.length} 个项目`} />
            <CardBody className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="w-full max-w-[280px]">
                  <Input compact placeholder="搜索项目编号或名称" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                <Tabs
                  variant="segmented"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  ariaLabel="项目状态筛选"
                  items={[
                    { id: 'all', label: '全部' },
                    { id: 'active', label: '进行中' },
                    { id: 'completed', label: '已完成' },
                    { id: 'draft', label: '草稿' },
                  ]}
                />
              </div>
              <DataTable
                columns={columns}
                rows={filtered}
                rowKey={(p) => p.id}
                empty={
                  <EmptyState
                    title={projects.length === 0 ? '暂无项目' : '无匹配项目'}
                    description={projects.length === 0 ? '点击右上角「新建项目」开始编制第一份标书。' : '试试调整搜索关键词或状态筛选。'}
                  />
                }
              />
            </CardBody>
          </Card>
        </div>

        <div className="xl:col-span-3">
          <AssetExpiryWidget onSectionChange={onSectionChange} onCountChange={setExpiringCount} />
        </div>
      </div>

      <ConfirmDialog
        open={!!deleteTarget}
        danger
        title="确认删除项目？"
        description={`确认删除项目「${deleteTarget?.name ?? ''}」？其工作区数据将被清空，此操作不可撤销。`}
        confirmText="删除项目"
        busy={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteTarget(null)}
      />

      <CreateProjectModal
        open={showCreate}
        onOpenChange={setShowCreate}
        onCreate={async (name, description) => {
          try {
            await createAndSwitch(name, description);
          } catch (err) {
            const ex = err as { response?: { status?: number; data?: { conflictingProjectCode?: string } } };
            if (ex.response?.status === 409 && ex.response.data?.conflictingProjectCode) {
              const conflicting = projects.find((p) => p.projectCode === ex.response!.data!.conflictingProjectCode);
              if (conflicting) {
                setShowCreate(false);
                setBlockProject(conflicting);
                return;
              }
            }
            throw err;
          }
          await qc.invalidateQueries({ queryKey: ['projects', 'stats'] });
          setShowCreate(false);
          showToast('项目已创建', 'success');
          onSectionChange('technical-plan');
        }}
        onError={(msg) => showToast(msg, 'error')}
      />

      <BlockCreateProjectDialog
        open={!!blockProject}
        conflictingProject={blockProject}
        busy={blockBusy}
        onContinue={() => { void handleBlockContinue(); }}
        onDelete={() => { void handleBlockDelete(); }}
        onCancel={() => setBlockProject(null)}
      />
    </div>
  );
}

export default DashboardPage;
