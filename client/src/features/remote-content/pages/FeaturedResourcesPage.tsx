import { useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import MarkdownRenderer from '../../../shared/ui/MarkdownRenderer';
import { AlertBanner, Button, PageHeader } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';
import { fetchRemoteResources, getRemoteContentErrorMessage, type RemoteResource } from '../../../shared/api/remote-content';

const clickCountFormatter = new Intl.NumberFormat('zh-CN');
const coverTones = ['blue', 'violet', 'cyan', 'slate'] as const;

function formatClickCount(value: number): string {
  const count = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  return clickCountFormatter.format(count);
}

function getCoverTone(item: RemoteResource): string {
  const seed = `${item.id}:${item.title}`;
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return coverTones[hash % coverTones.length];
}

function ResourceCover({ item }: { item: RemoteResource }) {
  if (item.imageUrl) {
    return <img className="remote-resource-cover is-image" src={item.imageUrl} alt="" loading="lazy" />;
  }
  return (
    <span className={`remote-resource-cover is-${getCoverTone(item)}`} aria-hidden="true">
      <small>{item.tags[0] || '资源'}</small>
      <strong>{Array.from(item.title || '资源').slice(0, 4).join('')}</strong>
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
    <div className={`${pageShell} remote-content-page remote-resources-page`}>
      <PageHeader
        title="精选资源"
        subtitle="安装包、资料与工具入口；点击条目查看下载说明，外部链接将在新窗口打开。"
        actions={
          <form className="remote-resource-search" onSubmit={submitSearch}>
            <input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="搜索标题、标签或介绍"
              aria-label="搜索精选资源"
              maxLength={80}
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
        <div className="remote-content-state">正在加载精选资源…</div>
      ) : isError ? (
        <div className="remote-content-state is-error">
          <strong>资源加载失败</strong>
          <span>{getRemoteContentErrorMessage(error)}</span>
          <button type="button" className="primary-action" onClick={() => void refetch()}>重试</button>
        </div>
      ) : items.length === 0 ? (
        <div className="remote-content-state">
          <strong>暂无资源</strong>
          <span>{query ? '没有匹配当前关键词的资源。' : '资源管理后台还没有上架资源。'}</span>
        </div>
      ) : (
        <div className="remote-resource-grid">
          {items.map((item) => (
            <button key={item.id} type="button" className="remote-resource-card" onClick={() => setSelected(item)}>
              <ResourceCover item={item} />
              <span className="remote-resource-copy">
                <span className="remote-resource-tags">
                  {(item.tags.length ? item.tags : ['资源']).map((tag) => <span key={tag}>{tag}</span>)}
                </span>
                <strong>{item.title}</strong>
                <span className="remote-resource-description">{item.description}</span>
                <small>累计点击 {formatClickCount(item.clickCount)} 次</small>
              </span>
            </button>
          ))}
        </div>
      )}

      <Dialog.Root open={Boolean(selected)} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="remote-content-dialog-overlay" />
          <Dialog.Content className="remote-content-dialog" aria-describedby={undefined}>
            <div className="remote-resource-dialog-head">
              <div>
                <span className="section-kicker">{selected?.tags.length ? selected.tags.join(' · ') : '资源详情'}</span>
                <Dialog.Title>{selected?.title || '资源详情'}</Dialog.Title>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="remote-content-dialog-close" aria-label="关闭资源详情">×</button>
              </Dialog.Close>
            </div>
            {selected ? (
              <>
                <Dialog.Description className="remote-resource-dialog-description">
                  {selected.description || '暂无资源介绍。'}
                </Dialog.Description>
                <div className="remote-resource-dialog-body">
                  <ResourceCover item={selected} />
                  <div className="markdown-viewer remote-content-markdown">
                    <MarkdownRenderer allowRawHtml={false}>
                      {selected.modalContent || '暂无下载说明。'}
                    </MarkdownRenderer>
                  </div>
                </div>
                <div className="remote-content-dialog-actions">
                  <Dialog.Close className="primary-action" type="button">知道了</Dialog.Close>
                </div>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
