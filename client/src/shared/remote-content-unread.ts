// 远端公告/更新日志的已读基准保存在浏览器 localStorage（与桌面端按发布时间比较的口径一致）。
// 不写服务端：同一账号在不同浏览器上的已读状态允许各自维护，避免为低价值状态增加数据库表。

export const NOTICE_SEEN_STORAGE_KEY = 'yibiao_web_notice_seen_updated_at';
export const CHANGELOG_SEEN_STORAGE_KEY = 'yibiao_web_changelog_seen_published_at';
export const REMOTE_CONTENT_SEEN_EVENT = 'yibiao:web-remote-content-seen';

export function isRemoteContentUnread(latestTimestamp: string, seenTimestamp: string): boolean {
  return Boolean(latestTimestamp) && latestTimestamp > seenTimestamp;
}

export function readSeenTimestamp(storageKey: string): string {
  try {
    return localStorage.getItem(storageKey) || '';
  } catch {
    return '';
  }
}

/** 记录已读时间（只前进不后退），并通知侧栏/二级菜单重新计算未读标记。 */
export function markRemoteContentSeen(storageKey: string, latestTimestamp: string): void {
  if (!latestTimestamp || latestTimestamp <= readSeenTimestamp(storageKey)) return;
  try {
    localStorage.setItem(storageKey, latestTimestamp);
  } catch {
    // 已读记录写入失败不影响阅读；下次打开可能仍显示未读标记。
  }
  try {
    window.dispatchEvent(new Event(REMOTE_CONTENT_SEEN_EVENT));
  } catch {
    // 非浏览器环境（单测）没有 window 时忽略事件派发。
  }
}

export function latestTimestamp(values: Array<string | undefined | null>): string {
  return values.reduce<string>((latest, value) => {
    const current = value || '';
    return current > latest ? current : latest;
  }, '');
}
