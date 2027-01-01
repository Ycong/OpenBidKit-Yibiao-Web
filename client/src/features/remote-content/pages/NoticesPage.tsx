import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import MarkdownRenderer from '../../../shared/ui/MarkdownRenderer';
import { AlertBanner, Badge, Button, EmptyState, PageHeader } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';
import { fetchRemoteNotices, getRemoteContentErrorMessage, type RemoteNotice, type RemoteNoticeMedia } from '../../../shared/api/remote-content';
import {
  NOTICE_SEEN_STORAGE_KEY,
  isRemoteContentUnread,
  latestTimestamp,
  markRemoteContentSeen,
  readSeenTimestamp,
} from '../../../shared/remote-content-unread';

const stateCard = 'rounded-lg border border-line bg-surface';

function NoticeMedia({ media, title }: { media: RemoteNoticeMedia; title: string }) {
  const mediaElement = media.kind === 'video' ? (
    <video className="max-h-[420px] w-full max-w-2xl rounded-lg border border-line bg-black" src={media.url} controls preload="metadata" aria-label={title} />
  ) : (
    <img className="max-h-[420px] max-w-full rounded-lg border border-line object-contain" src={media.url} alt={title} />
  );

  return (
    <div className="flex flex-col items-start gap-2">
      {media.kind === 'image' && media.linkUrl ? (
        <a href={media.linkUrl} target="_blank" rel="noopener noreferrer" aria-label={`查看公告详情：${title}`} className="max-w-full">
          {mediaElement}
        </a>
      ) : mediaElement}
      {media.kind === 'video' && media.linkUrl ? (
        <a className="text-[13px] font-medium text-brand hover:underline" href={media.linkUrl} target="_blank" rel="noopener noreferrer">
          查看详情
        </a>
      ) : null}
    </div>
  );
}

function NoticeBody({ notice }: { notice: RemoteNotice }) {
  return (
    <div className="mt-5 flex flex-col gap-4">
      {notice.noticeType === 'image' && notice.media ? <NoticeMedia media={notice.media} title={notice.title} /> : null}
      {notice.content ? (
        <div className="markdown-viewer min-w-0 text-[13px] leading-[1.7] text-ink">
          <MarkdownRenderer allowRawHtml={false}>{notice.content}</MarkdownRenderer>
        </div>
      ) : null}
    </div>
  );
}

export default function NoticesPage() {
  const [selectedId, setSelectedId] = useState('');
  const [unreadIds, setUnreadIds] = useState<Set<string>>(new Set());
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['remote-content', 'notices'],
    queryFn: fetchRemoteNotices,
    retry: 1,
    staleTime: 2 * 60 * 1000,
  });
  const items = data?.notices ?? [];
  const selected = items.find((item) => item.id === selectedId) ?? items[0];

  useEffect(() => {
    if (!data) return;
    const seenBefore = readSeenTimestamp(NOTICE_SEEN_STORAGE_KEY);
    setUnreadIds(new Set(
      data.notices
        .filter((item) => isRemoteContentUnread(item.updatedAt, seenBefore))
        .map((item) => item.id),
    ));
    const latest = latestTimestamp(data.notices.map((item) => item.updatedAt));
    if (latest) markRemoteContentSeen(NOTICE_SEEN_STORAGE_KEY, latest);
  }, [data]);

  const selectNotice = (id: string) => {
    setSelectedId(id);
    setUnreadIds((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
  };

  return (
    <div className={pageShell}>
      <PageHeader
        title="公告"
        subtitle="查看产品公告、维护通知与活动信息；公告由已登录用户读取，不执行公告中的脚本或代码。"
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
        <div className={stateCard}><EmptyState title="正在加载公告…" /></div>
      ) : isError ? (
        <div className={stateCard}>
          <EmptyState
            title="公告加载失败"
            description={getRemoteContentErrorMessage(error)}
            action={<Button variant="outline" onClick={() => void refetch()}>重试</Button>}
          />
        </div>
      ) : items.length === 0 ? (
        <div className={stateCard}>
          <EmptyState title="暂无公告" description="当前没有启用中的公告，稍后再来看看。" />
        </div>
      ) : (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
          <aside className="flex max-h-[520px] min-h-[200px] flex-col gap-1.5 overflow-y-auto rounded-lg border border-line bg-surface p-2" aria-label="公告列表">
            {items.map((item) => {
              const unread = unreadIds.has(item.id);
              const active = selected?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-md border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    active ? 'border-brand/30 bg-brand-subtle' : 'border-transparent hover:bg-surface-subtle',
                  )}
                  onClick={() => selectNotice(item.id)}
                >
                  <span className="flex items-start justify-between gap-2 text-[13px] font-medium leading-5 text-ink">
                    <span className="min-w-0 break-words">{item.title}</span>
                    {unread ? <Badge tone="info" className="shrink-0">未读</Badge> : null}
                  </span>
                  <span className="text-[11px] text-ink-muted">{item.noticeType === 'image' ? '图片公告' : '文字公告'}</span>
                  <span className="text-[11px] tabular-nums text-ink-muted">{item.updatedAt || '时间未知'}</span>
                </button>
              );
            })}
          </aside>
          {selected ? (
            <article className="min-w-0 rounded-lg border border-line bg-surface p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <h2 className="m-0 text-lg font-semibold leading-7 text-ink">{selected.title}</h2>
              <div className="mt-1 text-xs tabular-nums text-ink-muted">公告时间：{selected.updatedAt || '未提供'}</div>
              <NoticeBody notice={selected} />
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
