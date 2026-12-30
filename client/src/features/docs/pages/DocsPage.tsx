import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import MarkdownRenderer from '../../../shared/ui/MarkdownRenderer';
import { useToast } from '../../../shared/ui';
import { Button, ConfirmDialog, PageHeader } from '../../../shared/ui/primitives';
import { pageShell, panelCard, textAction, textActionDanger } from '../../../shared/ui/patterns';
import { useAuth } from '../../../shared/api/auth';
import DocEditor from '../components/DocEditor';
import {
  groupDocs,
  useDeleteDoc,
  useDoc,
  useDocs,
  useReorderDocs,
} from '../api/docs';

type Editing = { mode: 'create' | 'edit'; id?: string };

// 使用文档单 section 视图（由顶级菜单「使用文档」的子菜单 使用/配置 进入）。
// 当前文章 ID 写入 URL /docs/:section/:articleId?，支持深链刷新与浏览器前进后退。
export default function DocsPage({ section }: { section: 'usage' | 'config' }) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const { showToast } = useToast();
  const navigate = useNavigate();
  const { articleId } = useParams<{ articleId?: string }>();

  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null);

  const { data: list } = useDocs();
  const grouped = useMemo(() => groupDocs(list ?? []), [list]);
  const items = grouped[section];
  const currentId = articleId && items.some((item) => item.id === articleId)
    ? articleId
    : items[0]?.id ?? null;

  const deleteDoc = useDeleteDoc();
  const reorderDocs = useReorderDocs();

  const { data: selectedDetail, isLoading: detailLoading } = useDoc(editing ? undefined : currentId);

  const selectItem = (id: string) => {
    setEditing(null);
    navigate(`/docs/${section}/${id}`);
  };

  const startEdit = (id: string) => {
    navigate(`/docs/${section}/${id}`);
    setEditing({ mode: 'edit', id });
  };

  const startCreate = () => {
    setEditing({ mode: 'create' });
  };

  const move = async (id: string, dir: -1 | 1) => {
    const idx = items.findIndex((it) => it.id === id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= items.length) return;
    const next = [...items];
    [next[idx], next[target]] = [next[target], next[idx]];
    const payload = next.map((it, i) => ({ id: it.id, sortOrder: i + 1 }));
    try {
      await reorderDocs.mutateAsync({ section, items: payload });
    } catch {
      showToast('排序失败', 'error');
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await deleteDoc.mutateAsync(deleting.id);
      showToast('已删除', 'success');
      if (currentId === deleting.id) navigate(`/docs/${section}`);
      setDeleting(null);
    } catch {
      showToast('删除失败', 'error');
    }
  };

  return (
    <div className={pageShell}>
      <PageHeader
        title={section === 'usage' ? '使用文档' : '配置文档'}
        subtitle="查阅系统使用与配置说明；文章 ID 已同步至地址栏，支持深链分享。"
        actions={isAdmin ? <Button size="sm" onClick={startCreate}><Plus className="h-3.5 w-3.5" />新增文章</Button> : undefined}
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className={`${panelCard} flex flex-col p-2`}>
          {items.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-ink-muted">{isAdmin ? '暂无文章，点击右上角新增' : '暂无文章'}</div>
          ) : (
            <nav className="flex flex-col gap-1" aria-label="文档目录">
              {items.map((item, idx) => (
                <div
                  key={item.id}
                  className={`flex items-center justify-between gap-2 rounded-md px-3 py-2 transition-colors ${item.id === currentId && !editing ? 'bg-brand-subtle text-brand' : 'text-ink hover:bg-surface-subtle'}`}
                >
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-[13px] font-medium" onClick={() => selectItem(item.id)}>
                    {item.title}
                  </button>
                  {isAdmin && (
                    <div className="flex shrink-0 items-center gap-2">
                      <button type="button" className="text-xs text-ink-muted hover:text-ink" title="上移" disabled={idx === 0} onClick={() => void move(item.id, -1)}>↑</button>
                      <button type="button" className="text-xs text-ink-muted hover:text-ink" title="下移" disabled={idx === items.length - 1} onClick={() => void move(item.id, 1)}>↓</button>
                      <button type="button" className={textAction} title="编辑" onClick={() => startEdit(item.id)}>✎</button>
                      <button type="button" className={textActionDanger} title="删除" onClick={() => setDeleting({ id: item.id, title: item.title })}>✕</button>
                    </div>
                  )}
                </div>
              ))}
            </nav>
          )}
        </aside>

        <div key={editing ? `edit-${editing.id ?? 'new'}` : currentId ?? 'empty'} className={`${panelCard} min-h-[60vh] overflow-auto p-6`}>
          {editing ? (
            <DocEditor
              mode={editing.mode}
              id={editing.id}
              section={section}
              onSaved={(id) => {
                setEditing(null);
                if (id) navigate(`/docs/${section}/${id}`);
              }}
              onCancel={() => setEditing(null)}
            />
          ) : selectedDetail ? (
            <div className="markdown-viewer docs-article">
              <MarkdownRenderer>{selectedDetail.content}</MarkdownRenderer>
            </div>
          ) : detailLoading ? (
            <div className="text-center text-[13px] text-ink-muted">加载中…</div>
          ) : (
            <div className="text-center text-[13px] text-ink-secondary">暂无内容</div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={!!deleting}
        title="确认删除文章"
        description={deleting ? `删除「${deleting.title}」？此操作不可撤销。` : undefined}
        confirmText="删除"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
        busy={deleteDoc.isPending}
      />
    </div>
  );
}
