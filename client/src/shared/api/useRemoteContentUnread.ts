import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchRemoteLatestChangelogPublishedAt, fetchRemoteLatestNoticeUpdatedAt } from './remote-content';
import {
  CHANGELOG_SEEN_STORAGE_KEY,
  NOTICE_SEEN_STORAGE_KEY,
  REMOTE_CONTENT_SEEN_EVENT,
  isRemoteContentUnread,
  readSeenTimestamp,
} from '../remote-content-unread';

const POLL_INTERVAL_MS = 30 * 60 * 1000;

/**
 * 公告 / 更新日志未读状态：启动时及每 30 分钟查询最新时间，
 * 与浏览器本地已读基准比较；页面标记已读后通过自定义事件即时刷新。
 */
export function useRemoteContentUnread(enabled = true) {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const handleSeen = () => setRevision((value) => value + 1);
    window.addEventListener(REMOTE_CONTENT_SEEN_EVENT, handleSeen);
    return () => window.removeEventListener(REMOTE_CONTENT_SEEN_EVENT, handleSeen);
  }, []);

  const noticeQuery = useQuery({
    queryKey: ['remote-content', 'notices', 'latest'],
    queryFn: fetchRemoteLatestNoticeUpdatedAt,
    enabled,
    retry: 1,
    staleTime: 5 * 60 * 1000,
    refetchInterval: POLL_INTERVAL_MS,
  });
  const changelogQuery = useQuery({
    queryKey: ['remote-content', 'changelogs', 'latest'],
    queryFn: fetchRemoteLatestChangelogPublishedAt,
    enabled,
    retry: 1,
    staleTime: 5 * 60 * 1000,
    refetchInterval: POLL_INTERVAL_MS,
  });

  const latestNotice = noticeQuery.data || '';
  const latestChangelog = changelogQuery.data || '';

  const noticeUnread = useMemo(
    () => isRemoteContentUnread(latestNotice, readSeenTimestamp(NOTICE_SEEN_STORAGE_KEY)),
    // revision 变化表示本地已读基准已更新，需要重新计算。
    [latestNotice, revision],
  );
  const changelogUnread = useMemo(
    () => isRemoteContentUnread(latestChangelog, readSeenTimestamp(CHANGELOG_SEEN_STORAGE_KEY)),
    [latestChangelog, revision],
  );

  return { noticeUnread, changelogUnread };
}
