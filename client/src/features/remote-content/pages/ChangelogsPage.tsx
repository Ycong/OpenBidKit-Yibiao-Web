import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import MarkdownRenderer from '../../../shared/ui/MarkdownRenderer';
import { fetchRemoteChangelogs, getRemoteContentErrorMessage } from '../../../shared/api/remote-content';
import {
  CHANGELOG_SEEN_STORAGE_KEY,
  isRemoteContentUnread,
  latestTimestamp,
  markRemoteContentSeen,
  readSeenTimestamp,
} from '../../../shared/remote-content-unread';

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

  return (
    <div className="remote-content-page">
      <header className="remote-content-head">
        <div>
          <span className="section-kicker">服务与资源</span>
          <h2>更新日志</h2>
          <p>查看产品各版本的更新内容；Web 版本身由服务端统一部署升级。</p>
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
        <div className="remote-content-state">正在加载更新日志…</div>
      ) : isError ? (
        <div className="remote-content-state is-error">
          <strong>更新日志加载失败</strong>
          <span>{getRemoteContentErrorMessage(error)}</span>
          <button type="button" className="primary-action" onClick={() => void refetch()}>重试</button>
        </div>
      ) : items.length === 0 ? (
        <div className="remote-content-state">
          <strong>暂无更新日志</strong>
          <span>当前没有发布记录，稍后再来看看。</span>
        </div>
      ) : (
        <div className="remote-content-body">
          <aside className="remote-content-list" aria-label="版本列表">
            {items.map((item) => {
              const unread = unreadVersions.has(item.version);
              return (
                <button
                  key={item.version}
                  type="button"
                  className={`remote-content-list-item${selected?.version === item.version ? ' is-active' : ''}`}
                  onClick={() => setSelectedVersion(item.version)}
                >
                  <span className="remote-content-list-title">
                    v{item.version}
                    {unread ? <span className="remote-content-unread-pill">未读</span> : null}
                  </span>
                  <span className="remote-content-list-meta">{item.publishedAt || '时间未知'}</span>
                </button>
              );
            })}
          </aside>
          {selected ? (
            <article className="remote-content-article">
              <h1>v{selected.version}</h1>
              <div className="remote-content-article-meta">发布时间：{selected.publishedAt || '未提供'}</div>
              <div className="markdown-viewer remote-content-markdown">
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
