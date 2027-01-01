import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import MarkdownRenderer from '../../../shared/ui/MarkdownRenderer';
import {
  AlertBanner,
  Badge,
  Button,
  DialogClose,
  DialogContent,
  EmptyState,
  PageHeader,
} from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';
import { fetchRemoteResources, getRemoteContentErrorMessage, type RemoteResource } from '../../../shared/api/remote-content';

const clickCountFormatter = new Intl.NumberFormat('zh-CN');
const coverTones = ['blue', 'violet', 'cyan', 'slate'] as const;
type CoverTone = (typeof coverTones)[number];

const coverToneClass: Record<CoverTone, string> = {
  blue: 'bg-brand-subtle text-brand',
  violet: 'bg-[var(--status-info-bg)] text-[var(--status-info)]',
  cyan: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  slate: 'bg-surface-subtle text-ink-secondary',
};

const stateCard = 'rounded-lg border border-line bg-surface';

function formatClickCount(value: number): string {
  const count = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  return clickCountFormatter.format(count);
}

function getCoverTone(item: RemoteResource): CoverTone {
  const seed = `${item.id}:${item.title}`;
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return coverTones[hash % coverTones.length];
}

function ResourceCover({ item, compact = false }: { item: RemoteResource; compact?: boolean }) {
  if (item.imageUrl) {
    return (
      <img
        className={cn('w-full object-cover', compact ? 'h-40 rounded-md' : 'h-28')}
        src={item.imageUrl}
        alt=""
        loading="lazy"
      />
    );
  }
  return (
    <span
      className={cn(
        'flex w-full flex-col justify-end gap-0.5 px-4 py-3',
        compact ? 'h-32 rounded-md' : 'h-28',
        coverToneClass[getCoverTone(item)],
      )}
      aria-hidden="true"
    >
      <small className="text-[11px] font-medium opacity-80">{item.tags[0] || '资源'}</small>
      <strong className="text-base font-semibold leading-6">{Array.from(item.title || '资源').slice(0, 4).join('')}</strong>
    </span>
  );
}

export default function FeaturedResourcesPage() {
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<RemoteResource | null>(null);
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['remote-content', 'resources', query],
    queryFn: () => fetchRemoteResources(query),
    retry: 1,
    staleTime: 2 * 60 * 1000,
  });
  const items = data?.resources ?? [];

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = searchInput.trim();
    if (next === query) void refetch();
    else setQuery(next);
  };

  return (
    <div className={pageShell}>
      <PageHeader
        title="精选资源"
        subtitle="安装包、资料与工具入口；点击条目查看下载说明，外部链接将在新窗口打开。"
        actions={
          <form className="flex w-full flex-wrap items-center gap-2 sm:w-auto" onSubmit={submitSearch}>
            <input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="搜索标题、标签或介绍"
              aria-label="搜索精选资源"
              maxLength={80}
              className="h-9 w-[220px] max-w-full rounded-md border border-line-strong bg-control px-3 text-[13px] text-ink placeholder:text-ink-muted focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            />
            <Button type="submit" disabled={isFetching}>
              {isFetching ? '搜索中…' : '搜索'}
            </Button>
          </form>
        }
      />

      {data?.stale ? (
        <AlertBanner tone="warning">远端资源服务暂时不可用，当前显示最近一次成功获取的缓存内容。</AlertBanner>
      ) : null}

      {isLoading ? (
        <div className={stateCard}><EmptyState title="正在加载精选资源…" /></div>
      ) : isError ? (
        <div className={stateCard}>
          <EmptyState
            title="资源加载失败"
            description={getRemoteContentErrorMessage(error)}
            action={<Button variant="outline" onClick={() => void refetch()}>重试</Button>}
          />
        </div>
      ) : items.length === 0 ? (
        <div className={stateCard}>
          <EmptyState
            title="暂无资源"
            description={query ? '没有匹配当前关键词的资源。' : '资源管理后台还没有上架资源。'}
          />
        </div>
      ) : (
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-surface text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors hover:border-line-strong hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              onClick={() => setSelected(item)}
            >
              <ResourceCover item={item} />
              <span className="flex min-w-0 flex-1 flex-col gap-2 p-4">
                <span className="flex flex-wrap gap-1.5">
                  {(item.tags.length ? item.tags : ['资源']).map((tag) => <Badge key={tag} tone="neutral">{tag}</Badge>)}
                </span>
                <strong className="break-words text-sm font-semibold leading-5 text-ink">{item.title}</strong>
                <span className="line-clamp-2 text-xs leading-5 text-ink-secondary">{item.description || '暂无资源介绍。'}</span>
                <small className="mt-auto pt-1 text-[11px] tabular-nums text-ink-muted">累计点击 {formatClickCount(item.clickCount)} 次</small>
              </span>
            </button>
          ))}
        </div>
      )}

      <DialogContent
        open={Boolean(selected)}
        onOpenChange={(open) => { if (!open) setSelected(null); }}
        title={selected?.title || '资源详情'}
        description={selected?.description || undefined}
        size="lg"
        className="max-w-2xl"
        footer={<DialogClose asChild><Button variant="outline">知道了</Button></DialogClose>}
      >
        {selected ? (
          <div className="flex flex-col gap-4">
            {selected.tags.length ? (
              <div className="flex flex-wrap gap-1.5">
                {selected.tags.map((tag) => <Badge key={tag} tone="neutral">{tag}</Badge>)}
              </div>
            ) : null}
            <ResourceCover item={selected} compact />
            <div className="markdown-viewer min-w-0 text-[13px] leading-[1.7] text-ink">
              <MarkdownRenderer allowRawHtml={false}>
                {selected.modalContent || '暂无下载说明。'}
              </MarkdownRenderer>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </div>
  );
}
