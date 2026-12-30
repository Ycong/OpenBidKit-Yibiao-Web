import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useToast } from '../../../shared/ui';
import { Badge, Button, ConfirmDialog, PageHeader, Tabs } from '../../../shared/ui/primitives';
import { pageShell, panelCard, textAction, textActionDanger } from '../../../shared/ui/patterns';
import { useAuth } from '../../../shared/api/auth';
import type { ExportTemplateRecord } from '../../../shared/types/exportFormat';
import { DEFAULT_EXPORT_FORMAT } from '../../../shared/types/exportFormat';
import { buildExportFormatCssVars } from '../../../shared/utils/exportFormatCss';
import { TemplatePreview } from './ExportFormatPage';

interface MyTemplatesPageProps {
  onCreateTemplate: () => void;
  onEditTemplate: (templateId: string) => void;
}

type TemplateFilter = 'mine' | 'shared' | 'all';

const templateDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function MyTemplatesPage({ onCreateTemplate, onEditTemplate }: MyTemplatesPageProps) {
  const { showToast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [filter, setFilter] = useState<TemplateFilter>('mine');
  const [templates, setTemplates] = useState<ExportTemplateRecord[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<ExportTemplateRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState('');

  const systemTemplates = useMemo(() => templates.filter((t) => t.is_system), [templates]);
  const visibleUserTemplates = useMemo(() => {
    const userTemplates = templates.filter((t) => !t.is_system);
    if (filter === 'shared') return userTemplates.filter((t) => t.is_shared);
    if (filter === 'all') return userTemplates;
    // mine：当前用户创建的（含自己私有的 + 自己创建的共享）。
    return userTemplates.filter((t) => t.owner_id === user?.id);
  }, [templates, filter, user?.id]);
  const visibleTemplates = useMemo(() => [...systemTemplates, ...visibleUserTemplates], [systemTemplates, visibleUserTemplates]);

  const selectedTemplate = visibleTemplates.find((t) => t.template_id === selectedId) || visibleTemplates[0] || null;
  const previewConfig = selectedTemplate?.config || DEFAULT_EXPORT_FORMAT;
  const previewStyle = useMemo<CSSProperties>(() => buildExportFormatCssVars(previewConfig), [previewConfig]);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const items = await window.yibiao?.templates.list();
      const nextTemplates = items || [];
      setTemplates(nextTemplates);
      setSelectedId((prev) => (nextTemplates.some((t) => t.template_id === prev) ? prev : nextTemplates[0]?.template_id || ''));
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取模板列表失败', 'error');
      setTemplates([]);
      setSelectedId('');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  // admin 切换到「全部用户」外的筛选时，若当前选中的 tab 被 admin 收回（不会发生，仅兜底）。
  const handleToggleShared = async (template: ExportTemplateRecord) => {
    setTogglingId(template.template_id);
    try {
      const next = !template.is_shared;
      await window.yibiao?.templates.setShared(template.template_id, next);
      showToast(next ? '已设为共享' : '已取消共享', 'success');
      await loadTemplates();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '调整共享失败', 'error');
    } finally {
      setTogglingId(null);
    }
  };

  const handleDuplicate = async (template: ExportTemplateRecord) => {
    if (duplicatingId) return;
    setDuplicatingId(template.template_id);
    try {
      const copy = await window.yibiao?.templates.duplicate(template.template_id);
      if (!copy) throw new Error('复制模板失败');
      await loadTemplates();
      setSelectedId(copy.template_id);
      setFilter('mine');
      showToast(`已复制为“${copy.template_name}”`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '复制模板失败', 'error');
    } finally {
      setDuplicatingId('');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;

    setDeleting(true);
    try {
      const result = await window.yibiao?.templates.delete(deleteTarget.template_id);
      const nextTemplates = templates.filter((t) => t.template_id !== deleteTarget.template_id);
      setTemplates(nextTemplates);
      setSelectedId((prev) => (prev === deleteTarget.template_id ? nextTemplates[0]?.template_id || '' : prev));
      setDeleteTarget(null);
      showToast(result?.message || '模板已删除', result?.success === false ? 'info' : 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除模板失败', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const filterTabs: { key: TemplateFilter; label: string }[] = [
    { key: 'mine', label: '我的模板' },
    { key: 'shared', label: '共享模板' },
    ...(isAdmin ? [{ key: 'all' as const, label: '全部用户' }] : []),
  ];

  const emptyCopy = filter === 'shared'
    ? { strong: '还没有共享模板', span: '管理员将模板设为共享后，会出现在这里供全员使用。' }
    : filter === 'all'
      ? { strong: '还没有任何用户保存模板', span: '所有用户保存的导出模板都会汇总在这里。' }
      : { strong: '还没有保存模板', span: '进入新建模板页配置排版样式，保存后会出现在这里。' };

  const renderTemplateCard = (template: ExportTemplateRecord) => {
    const selected = selectedTemplate?.template_id === template.template_id;
    const canEdit = !!template.can_edit;
    const busy = togglingId === template.template_id;
    return (
      <article
        key={template.template_id}
        className={`rounded-lg border p-3.5 transition-colors ${selected ? 'border-brand bg-brand-subtle' : 'border-line bg-surface hover:bg-surface-subtle/60'}`}
      >
        <button type="button" className="flex w-full flex-col gap-1 text-left" onClick={() => setSelectedId(template.template_id)}>
          <span className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-ink">
            {template.template_name}
            {template.is_system ? <Badge tone="neutral">系统预设</Badge> : null}
            {template.is_shared && !template.is_system ? <Badge tone="brand">共享</Badge> : null}
          </span>
          <small className="text-xs tabular-nums text-ink-muted">
            {filter === 'all' && !template.is_system && template.owner_name ? `归属：${template.owner_name} · ` : ''}
            {template.is_system ? '系统内置 · 只读 · ' : ''}
            更新于 {formatTemplateDate(template.updated_at)}
          </small>
        </button>
        <div className="mt-2.5 flex items-center gap-3 border-t border-line pt-2">
          {isAdmin && !template.is_system ? (
            <button
              type="button"
              className={textAction}
              onClick={() => void handleToggleShared(template)}
              disabled={busy}
              title={template.is_shared ? '点击取消共享' : '点击设为共享'}
            >
              {busy ? '处理中' : template.is_shared ? '● 共享' : '○ 私有'}
            </button>
          ) : null}
          {template.is_system ? (
            <button type="button" className={textAction} disabled={duplicatingId === template.template_id} onClick={() => void handleDuplicate(template)}>
              {duplicatingId === template.template_id ? '复制中' : '复制'}
            </button>
          ) : canEdit ? (
            <>
              <button type="button" className={textAction} onClick={() => onEditTemplate(template.template_id)}>编辑</button>
              <button type="button" className={textActionDanger} onClick={() => setDeleteTarget(template)}>删除</button>
            </>
          ) : (
            <span className="text-xs text-ink-muted">只读</span>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className={pageShell}>
      <PageHeader
        title="导出模板"
        subtitle="查看、编辑和删除已保存的标书导出模板，共享模板全员可用。"
        actions={<Button onClick={onCreateTemplate}>新建模板</Button>}
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[360px_minmax(0,1fr)]">
        <section className={`${panelCard} flex flex-col`} aria-label="我的模板">
          <div className="border-b border-line px-4 pt-3">
            <Tabs
              items={filterTabs.map((tab) => ({ id: tab.key, label: tab.label }))}
              value={filter}
              onChange={(value) => { setFilter(value as TemplateFilter); setSelectedId(''); }}
              ariaLabel="模板筛选"
            />
          </div>
          <div className="flex max-h-[72vh] flex-col gap-3 overflow-y-auto p-4">
            {loading ? <div className="py-10 text-center text-[13px] text-ink-muted">正在读取模板…</div> : null}
            {!loading && systemTemplates.length > 0 ? (
              <>
                <div>
                  <h3 className="text-sm font-semibold text-ink">系统预设模板</h3>
                  <p className="text-xs text-ink-muted">不可编辑和删除，复制一份后即可自由调整。</p>
                </div>
                {systemTemplates.map(renderTemplateCard)}
              </>
            ) : null}
            {!loading ? (
              <>
                <h3 className="text-sm font-semibold text-ink">
                  {filter === 'shared' ? '共享模板' : filter === 'all' ? '全部用户模板' : '我的模板'}
                </h3>
                {visibleUserTemplates.length > 0 ? visibleUserTemplates.map(renderTemplateCard) : (
                  <div className="flex flex-col items-center gap-2 rounded-md border border-dashed border-line bg-surface-subtle px-4 py-10 text-center">
                    <strong className="text-sm font-semibold text-ink">{emptyCopy.strong}</strong>
                    <span className="text-[13px] text-ink-secondary">{emptyCopy.span}</span>
                    {filter === 'mine' ? <Button size="sm" onClick={onCreateTemplate}>新建第一个模板</Button> : null}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </section>

        <section className={`${panelCard} flex flex-col overflow-hidden`} aria-label="模板预览">
          {selectedTemplate ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
                <div>
                  <span className="text-xs text-ink-muted">实时预览</span>
                  <h3 className="text-sm font-semibold text-ink">{selectedTemplate.template_name}</h3>
                </div>
                {selectedTemplate.is_system ? (
                  <Button variant="outline" size="sm" disabled={duplicatingId === selectedTemplate.template_id} onClick={() => void handleDuplicate(selectedTemplate)}>
                    {duplicatingId === selectedTemplate.template_id ? '复制中' : '复制模板'}
                  </Button>
                ) : selectedTemplate.can_edit ? (
                  <Button variant="outline" size="sm" onClick={() => onEditTemplate(selectedTemplate.template_id)}>编辑模板</Button>
                ) : null}
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                <TemplatePreview config={previewConfig} previewStyle={previewStyle} />
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center gap-2 py-24 text-center">
              <strong className="text-sm font-semibold text-ink">暂无模板可预览</strong>
              <span className="text-[13px] text-ink-secondary">保存模板后，这里会展示模板效果。</span>
            </div>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除模板"
        description={`确定删除“${deleteTarget?.template_name || '未命名模板'}”吗？删除后无法在我的模板中继续编辑。`}
        confirmText="确认删除"
        danger
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => { if (!deleting) setDeleteTarget(null); }}
      />
    </div>
  );
}

function formatTemplateDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '时间未知';
  }
  return templateDateFormatter.format(date);
}

export default MyTemplatesPage;
