import { http } from './http';

export interface RemoteNoticeMedia {
  kind: 'image' | 'video';
  url: string;
  linkUrl: string;
  closeDelaySeconds: number;
  openLinkOnClose: boolean;
}

export interface RemoteNotice {
  id: string;
  clientNoticeId: string;
  title: string;
  content: string;
  noticeType: 'text' | 'image';
  media: RemoteNoticeMedia | null;
  updatedAt: string;
}

export interface RemoteChangelog {
  version: string;
  content: string;
  publishedAt: string;
}

export interface RemoteResource {
  id: string;
  title: string;
  description: string;
  tags: string[];
  modalContent: string;
  imageUrl: string;
  analyticsKey: string;
  clickCount: number;
}

export interface RemoteContentMeta {
  stale: boolean;
  fetchedAt: string;
}

export async function fetchRemoteNotices(): Promise<RemoteContentMeta & { notices: RemoteNotice[] }> {
  const { data } = await http.get<RemoteContentMeta & { notices: RemoteNotice[] }>('/remote-content/notices');
  return {
    notices: Array.isArray(data.notices) ? data.notices : [],
    stale: Boolean(data.stale),
    fetchedAt: data.fetchedAt || '',
  };
}

export async function fetchRemoteLatestNoticeUpdatedAt(): Promise<string> {
  const { data } = await http.get<{ latestUpdatedAt?: string }>('/remote-content/notices/latest');
  return data.latestUpdatedAt || '';
}

export async function fetchRemoteChangelogs(): Promise<RemoteContentMeta & { changelogs: RemoteChangelog[] }> {
  const { data } = await http.get<RemoteContentMeta & { changelogs: RemoteChangelog[] }>('/remote-content/changelogs');
  return {
    changelogs: Array.isArray(data.changelogs) ? data.changelogs : [],
    stale: Boolean(data.stale),
    fetchedAt: data.fetchedAt || '',
  };
}

export async function fetchRemoteLatestChangelogPublishedAt(): Promise<string> {
  const { data } = await http.get<{ latestPublishedAt?: string }>('/remote-content/changelogs/latest');
  return data.latestPublishedAt || '';
}

export async function fetchRemoteResources(query: string): Promise<RemoteContentMeta & { resources: RemoteResource[] }> {
  const { data } = await http.get<RemoteContentMeta & { resources: RemoteResource[] }>('/remote-content/resources', {
    params: query.trim() ? { q: query.trim() } : undefined,
  });
  return {
    resources: Array.isArray(data.resources) ? data.resources : [],
    stale: Boolean(data.stale),
    fetchedAt: data.fetchedAt || '',
  };
}

/** 从桥接/HTTP 错误中提取用户可读信息。 */
export function getRemoteContentErrorMessage(error: unknown): string {
  const candidate = error as { response?: { data?: { error?: string } }; message?: string } | null;
  return candidate?.response?.data?.error || candidate?.message || '远端内容加载失败，请稍后重试';
}
