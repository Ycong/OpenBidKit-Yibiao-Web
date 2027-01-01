import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import MarkdownRenderer from '../../../shared/ui/MarkdownRenderer';
import { AlertBanner, Badge, Button, EmptyState, PageHeader } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';
import { fetchRemoteChangelogs, getRemoteContentErrorMessage } from '../../../shared/api/remote-content';
import {
  CHANGELOG_SEEN_STORAGE_KEY,
  isRemoteContentUnread,
  latestTimestamp,
  markRemoteContentSeen,
  readSeenTimestamp,
} from '../../../shared/remote-content-unread';

const stateCard = 'rounded-lg border border-line bg-surface';

export default function ChangelogsPage() {
  const [selectedVersion, setSelectedVersion] = useState('');
  const [unreadVersions, setUnreadVersions] = useState<Set<string>>(new Set());
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['remote-content', 'changelogs'],
    queryFn: fetchRemoteChangelogs,
    retry: 1,
    staleTime: 2 * 60 * 1000,
  });
  const items = data?.changelogs ?? [];
  const selected = items.find((item) => item.version === selectedVersion) ?? items[0];

  useEffect(() => {
    if (!data) return;
    const seenBefore = readSeenTimestamp(CHANGELOG_SEEN_STORAGE_KEY);
    setUnreadVersions(new Set(
      data.changelogs
        .filter((item) => isRemoteContentUnread(item.publishedAt, seenBefore))
        .map((item) => item.version),
    ));
    const latest = latestTimestamp(data.changelogs.map((item) => item.publishedAt));
    if (latest) markRemoteContentSeen(CHANGELOG_SEEN_STORAGE_KEY, latest);
  }, [data]);

  const selectVersion = (version: string) => {
    setSelectedVersion(version);
    setUnreadVersions((previous) => {
      if (!previous.has(version)) return previous;
      const next = new Set(previous);
      next.delete(version);
      return next;
    });
  };

  return (
    <div className={pageShell}>
      <PageHeader
        title="更新日志"
        subtitle="查看产品各版本的更新内容；Web 版本身由服务端统一部署升级。"
        actions={
          <Button variant="outline" onClick={() => void refetch()} disabled={isFetching}>
            {isFetching ? '刷新中…' : '刷新'}
          </Button>
        }
      />

      {data?.stale ? (
        <AlertBanner tone="warning">远端服务暂时不可用，当前显示最近一次成功获取的缓存内容（{formatFetchedAt(data.fetchedAt)}）。</AlertBanner>
      ) : null}

      {isLoading ? (
        <div className={stateCard}><EmptyState title="正在加载更新日志…" /></div>
      ) : isError ? (
        <div className={stateCard}>
          <EmptyState
            title="更新日志加载失败"
            description={getRemoteContentErrorMessage(error)}
            action={<Button variant="outline" onClick={() => void refetch()}>重试</Button>}
          />
        </div>
      ) : items.length === 0 ? (
        <div className={stateCard}>
          <EmptyState title="暂无更新日志" description="当前没有发布记录，稍后再来看看。" />
        </div>
      ) : (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="flex max-h-[520px] min-h-[160px] flex-col gap-1.5 overflow-y-auto rounded-lg border border-line bg-surface p-2" aria-label="版本列表">
            {items.map((item) => {
              const unread = unreadVersions.has(item.version);
              const active = selected?.version === item.version;
              return (
                <button
                  key={item.version}
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-md border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    active ? 'border-brand/30 bg-brand-subtle' : 'border-transparent hover:bg-surface-subtle',
                  )}
                  onClick={() => selectVersion(item.version)}
                >
                  <span className="flex items-start justify-between gap-2 text-[13px] font-medium leading-5 text-ink">
                    <span className="min-w-0 break-words">v{item.version}</span>
                    {unread ? <Badge tone="info" className="shrink-0">未读</Badge> : null}
                  </span>
                  <span className="text-[11px] tabular-nums text-ink-muted">{item.publishedAt || '时间未知'}</span>
                </button>
              );
            })}
          </aside>
          {selected ? (
            <article className="min-w-0 rounded-lg border border-line bg-surface p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <h2 className="m-0 text-lg font-semibold leading-7 text-ink">v{selected.version}</h2>
              <div className="mt-1 text-xs tabular-nums text-ink-muted">发布时间：{selected.publishedAt || '未提供'}</div>
              <div className="markdown-viewer mt-5 min-w-0 text-[13px] leading-[1.7] text-ink">
                <MarkdownRenderer allowRawHtml={false}>{selected.content}</MarkdownRenderer>
              </div>
            </article>
          ) : null}
        </div>
      )}
    </div>
  );
}

function formatFetchedAt(value: string): string {
  if (!value) return '时间未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}
