// 资产/资质库页（三库共用，library prop 区分）：搜索 + 到期筛选 + 卡片网格 + 右侧编辑 Drawer + 预览。
// 不在列表拉文件字节（避免 N 次 blob 请求）；缩略用占位图块，预览弹窗才取真实文件。
import { useMemo, useState } from 'react';
import { FileText, Image as ImageIcon, Plus } from 'lucide-react';
import {
  useAssetItems,
  useDeleteAssetItem,
  type AssetLibraryId,
  type AssetItem,
  type ExpiryFilter,
} from '../api/assetLibrary';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Input,
  PageHeader,
  Skeleton,
  Tabs,
} from '../../../shared/ui/primitives';
import { useToast } from '../../../shared/ui';
import { daysUntil, expiryLabel, expiryTone, pageShell, panelCard, textAction, textActionDanger, toolbarBar } from '../../../shared/ui/patterns';
import AssetItemEditor from '../components/AssetItemEditor';
import AssetItemPreview from '../components/AssetItemPreview';

interface AssetLibraryPageProps {
  library: AssetLibraryId;
}

const LIBRARY_META: Record<AssetLibraryId, { title: string; subtitle: string; description: string }> = {
  tool: { title: '工具模板库', subtitle: '工具资产', description: '工具功能截图、软著、采购证明等。' },
  company: { title: '公司资质库', subtitle: '公司资质', description: '公司资质证书、认证证书等，支持到期提醒。' },
  personnel: { title: '人员资质库', subtitle: '人员资质', description: '人员资质证书、证书等，支持到期提醒。' },
};

function AssetLibraryPage({ library }: AssetLibraryPageProps) {
  const meta = LIBRARY_META[library];
  const { showToast } = useToast();
  const [q, setQ] = useState('');
  const [expiry, setExpiry] = useState<ExpiryFilter | undefined>(undefined);
  const { data, isLoading } = useAssetItems(library, { q, expiry });
  const deleteMut = useDeleteAssetItem(library);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<AssetItem | null>(null);
  const [previewItem, setPreviewItem] = useState<AssetItem | null>(null);
  const [deleting, setDeleting] = useState<AssetItem | null>(null);

  const counts = data?.counts ?? { expiring: 0, expired: 0 };
  const items = data?.items ?? [];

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
  const handleEdit = (item: AssetItem) => {
    setEditing(item);
    setEditorOpen(true);
  };
  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await deleteMut.mutateAsync(deleting.id);
      showToast('已删除', 'success');
      setDeleting(null);
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  return (
    <div className={pageShell}>
      <PageHeader
        title={meta.title}
        subtitle={meta.description}
        actions={(
          <Button onClick={handleNew}>
            <Plus className="h-4 w-4" />
            新增条目
          </Button>
        )}
      />

      <div className={toolbarBar}>
        <Input
          type="search"
          className="max-w-xs"
          placeholder="搜索名称、备注或标签"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="搜索条目"
        />
        <Tabs
          variant="segmented"
          items={tabs}
          value={expiry ?? 'all'}
          onChange={(value) => setExpiry(value === 'all' ? undefined : value as ExpiryFilter)}
          ariaLabel="到期筛选"
        />
        <span className="ml-auto text-xs tabular-nums text-ink-muted">共 {items.length} 条</span>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => <Skeleton key={idx} className="h-44 w-full" />)}
        </div>
      ) : items.length === 0 ? (
        <div className={panelCard}>
          <EmptyState
            title={q || expiry ? '无匹配条目' : '暂无条目'}
            description={q || expiry ? '请调整搜索关键词或到期筛选条件。' : '点击右上角「新增条目」上传资质文件。'}
            action={q || expiry ? <Button variant="outline" onClick={() => { setQ(''); setExpiry(undefined); }}>重置筛选</Button> : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => {
            const d = daysUntil(item.expiryDate);
            const hasImg = item.files.some((f) => f.mimeType.startsWith('image/'));
            return (
              <article key={item.id} className={`${panelCard} flex flex-col overflow-hidden`}>
                <button
                  type="button"
                  className="flex h-20 items-center justify-between gap-2 border-b border-line bg-surface-subtle px-4 text-left transition-colors hover:bg-brand-subtle"
                  onClick={() => setPreviewItem(item)}
                  aria-label={`预览 ${item.name}`}
                >
                  <span className="flex h-9 w-9 items-center justify-center rounded-md border border-line bg-surface text-brand">
                    {hasImg ? <ImageIcon className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                  </span>
                  <span className="text-xs tabular-nums text-ink-secondary">{item.files.length} 个文件</span>
                </button>
                <div className="flex flex-1 flex-col gap-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <strong className="min-w-0 truncate text-sm font-semibold text-ink" title={item.name}>{item.name}</strong>
                    {item.expiryDate && (
                      <Badge tone={expiryTone(d)}>
                        {expiryLabel(d)}
                      </Badge>
                    )}
                  </div>
                  {item.notes && <p className="line-clamp-2 text-[13px] leading-[1.6] text-ink-secondary">{item.notes}</p>}
                  {item.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {item.tags.map((t) => <Badge key={t} tone="neutral">{t}</Badge>)}
                    </div>
                  )}
                  <div className="mt-auto flex items-center gap-4 border-t border-line pt-2.5">
                    <button type="button" className={textAction} onClick={() => setPreviewItem(item)}>预览</button>
                    <button type="button" className={textAction} onClick={() => handleEdit(item)}>编辑</button>
                    <button type="button" className={textActionDanger} onClick={() => setDeleting(item)}>删除</button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <AssetItemEditor
        open={editorOpen}
        library={library}
        item={editing}
        onClose={() => setEditorOpen(false)}
      />
      <AssetItemPreview
        open={!!previewItem}
        library={library}
        item={previewItem}
        onClose={() => setPreviewItem(null)}
      />
      <ConfirmDialog
        open={!!deleting}
        title="删除条目"
        description={`确认删除「${deleting?.name ?? ''}」？其全部文件将被清除，此操作不可撤销。`}
        confirmText="删除"
        danger
        busy={deleteMut.isPending}
        onConfirm={() => void handleDelete()}
        onCancel={() => { if (!deleteMut.isPending) setDeleting(null); }}
      />
    </div>
  );
}

export default AssetLibraryPage;
