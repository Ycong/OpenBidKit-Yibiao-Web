import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import MarkdownRenderer from '../../../shared/ui/MarkdownRenderer';
import { fetchRemoteNotices, getRemoteContentErrorMessage, type RemoteNotice, type RemoteNoticeMedia } from '../../../shared/api/remote-content';
import {
  NOTICE_SEEN_STORAGE_KEY,
  isRemoteContentUnread,
  latestTimestamp,
  markRemoteContentSeen,
  readSeenTimestamp,
} from '../../../shared/remote-content-unread';

function NoticeMedia({ media, title }: { media: RemoteNoticeMedia; title: string }) {
  const mediaElement = media.kind === 'video' ? (
    <video className="remote-content-video" src={media.url} controls preload="metadata" aria-label={title} />
  ) : (
    <img className="remote-content-image" src={media.url} alt={title} />
  );

  return (
    <div className="remote-content-media">
      {media.kind === 'image' && media.linkUrl ? (
        <a href={media.linkUrl} target="_blank" rel="noopener noreferrer" aria-label={`查看公告详情：${title}`}>
          {mediaElement}
        </a>
      ) : mediaElement}
      {media.kind === 'video' && media.linkUrl ? (
        <a className="secondary-action remote-content-media-link" href={media.linkUrl} target="_blank" rel="noopener noreferrer">
          查看详情
        </a>
      ) : null}
    </div>
  );
}

function NoticeBody({ notice }: { notice: RemoteNotice }) {
  return (
    <>
      {notice.noticeType === 'image' && notice.media ? <NoticeMedia media={notice.media} title={notice.title} /> : null}
      {notice.content ? (
        <div className="markdown-viewer remote-content-markdown">
          <MarkdownRenderer allowRawHtml={false}>{notice.content}</MarkdownRenderer>
        </div>
      ) : null}
    </>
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

  return (
    <div className="remote-content-page">
      <header className="remote-content-head">
        <div>
          <span className="section-kicker">服务与资源</span>
          <h2>公告</h2>
          <p>查看产品公告、维护通知与活动信息；公告由已登录用户读取，不执行公告中的脚本或代码。</p>
        </div>
        <button type="button" className="secondary-action" onClick={() => void refetch()} disabled={isFetching}>
          {isFetching ? '刷新中…' : '刷新'}
        </button>
      </header>

      {data?.stale ? (
        <div className="remote-content-stale-banner" role="status">
          远端服务暂时不可用，当前显示最近一次成功获取的缓存内容（{formatFetchedAt(data.fetchedAt)}）。
        </div>
      ) : null}

      {isLoading ? (
        <div className="remote-content-state">正在加载公告…</div>
      ) : isError ? (
        <div className="remote-content-state is-error">
          <strong>公告加载失败</strong>
          <span>{getRemoteContentErrorMessage(error)}</span>
          <button type="button" className="primary-action" onClick={() => void refetch()}>重试</button>
        </div>
      ) : items.length === 0 ? (
        <div className="remote-content-state">
          <strong>暂无公告</strong>
          <span>当前没有启用中的公告，稍后再来看看。</span>
        </div>
      ) : (
        <div className="remote-content-body">
          <aside className="remote-content-list" aria-label="公告列表">
            {items.map((item) => {
              const unread = unreadIds.has(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`remote-content-list-item${selected?.id === item.id ? ' is-active' : ''}`}
                  onClick={() => setSelectedId(item.id)}
                >
                  <span className="remote-content-list-title">
                    {item.title}
                    {unread ? <span className="remote-content-unread-pill">未读</span> : null}
                  </span>
                  <span className="remote-content-list-meta">{item.noticeType === 'image' ? '图片公告' : '文字公告'}</span>
                  <span className="remote-content-list-meta">{item.updatedAt || '时间未知'}</span>
                </button>
              );
            })}
          </aside>
          {selected ? (
            <article className="remote-content-article">
              <h1>{selected.title}</h1>
              <div className="remote-content-article-meta">公告时间：{selected.updatedAt || '未提供'}</div>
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
