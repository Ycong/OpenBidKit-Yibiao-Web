// Web 版远端内容网关：公告、更新日志、精选资源。
// 桌面端由 Renderer 直连 analytics.agnet.top；Web 版改由服务端代理，统一处理
// 超时、缓存、旧缓存降级与响应清洗，路由只对已登录用户开放。
// 仅作为数据展示，不执行远端返回的任何代码。

const DEFAULT_BASE_URL = 'https://analytics.agnet.top';
// 与 Web 服务端现有埋点保持一致，沿用桌面产品的公共内容渠道；
// 部署方可分别通过环境变量指向独立的 Web 公告/日志项目。
const DEFAULT_PROJECT_NAME = 'yibiao-client';
const REQUEST_TIMEOUT_MS = 6000;
const FRESH_TTL_MS = 5 * 60 * 1000;
const STALE_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 30 * 1000;
const QUERY_MAX_LENGTH = 80;
const PROJECT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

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

export type RemoteContentKind = 'notices' | 'notices-latest' | 'changelogs' | 'changelogs-latest' | 'resources';

export interface RemoteFetchResult<T> {
  data: T;
  stale: boolean;
  fetchedAt: string;
}

interface CacheEntry {
  data: unknown;
  fetchedAt: number;
}

const contentCache = new Map<string, CacheEntry>();
const failureCache = new Map<string, number>();

/** 读取远端内容配置；环境变量非法时回退默认值，避免部署配置错误直接打挂进程。 */
export function getRemoteContentConfig(): { baseUrl: string; projectName: string } {
  const rawBase = String(process.env.YIBIAO_REMOTE_CONTENT_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  let baseUrl = DEFAULT_BASE_URL;
  try {
    const parsed = new URL(rawBase);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') baseUrl = rawBase;
  } catch {
    baseUrl = DEFAULT_BASE_URL;
  }

  const rawProject = String(process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME || DEFAULT_PROJECT_NAME).trim();
  const projectName = PROJECT_NAME_PATTERN.test(rawProject) ? rawProject : DEFAULT_PROJECT_NAME;
  return { baseUrl, projectName };
}

/** 请求路径与字段映射保持与桌面端公开接口一致，便于同一套内容同时服务桌面与 Web。 */
export function buildRemoteContentUrl(kind: RemoteContentKind, rawQuery = ''): string {
  const { baseUrl, projectName } = getRemoteContentConfig();
  const pathMap: Record<RemoteContentKind, string> = {
    notices: '/notices',
    'notices-latest': '/notices/latest',
    changelogs: '/changelogs',
    'changelogs-latest': '/changelogs/latest',
    resources: '/resources',
  };
  const url = new URL(`${baseUrl}${pathMap[kind]}`);
  url.searchParams.set('projectName', projectName);
  if (kind === 'resources') {
    const query = normalizeQuery(rawQuery);
    if (query) url.searchParams.set('q', query);
  }
  return url.toString();
}

function normalizeQuery(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, QUERY_MAX_LENGTH) : '';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function cleanText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function cleanContent(value: unknown, maxLength = 200_000): string {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

/** 仅接受 http(s) 绝对地址，过滤 javascript:、data: 等潜在危险跳转。 */
function safeHttpUrl(value: unknown, maxLength = 2048): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || raw.length > maxLength) return '';
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

function normalizeDelay(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.min(120, Math.max(0, Math.floor(num)));
}

function normalizeMedia(value: unknown): RemoteNoticeMedia | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const kind = raw.kind === 'image' || raw.kind === 'video' ? raw.kind : '';
  const url = safeHttpUrl(raw.url);
  if (!kind || !url) return null;
  return {
    kind,
    url,
    linkUrl: safeHttpUrl(raw.linkUrl),
    closeDelaySeconds: normalizeDelay(raw.closeDelaySeconds),
    openLinkOnClose: raw.openLinkOnClose === true,
  };
}

function normalizeNotice(value: unknown): RemoteNotice | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const id = cleanText(raw.id, 120);
  const clientNoticeId = cleanText(raw.clientNoticeId, 120);
  if (!id && !clientNoticeId) return null;
  const title = cleanText(raw.title, 200) || '公告';
  const content = cleanContent(raw.content);
  const updatedAt = cleanText(raw.updatedAt, 40);
  const media = raw.noticeType === 'image' ? normalizeMedia(raw.media) : null;
  if (raw.noticeType === 'image' && media) {
    return { id: id || clientNoticeId, clientNoticeId, title, content, noticeType: 'image', media, updatedAt };
  }
  if (!content) return null;
  return { id: id || clientNoticeId, clientNoticeId, title, content, noticeType: 'text', media: null, updatedAt };
}

function normalizeChangelog(value: unknown): RemoteChangelog | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const version = cleanText(raw.version, 40).replace(/^v/i, '');
  const content = cleanContent(raw.content);
  if (!version || !content) return null;
  return { version, content, publishedAt: cleanText(raw.publishedAt, 40) };
}

function normalizeResourceTags(value: unknown): string[] {
  const source = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[，,;；\n\r]+/) : [];
  const tags: string[] = [];
  for (const item of source) {
    const tag = cleanText(item, 40);
    if (tag && !tags.includes(tag)) tags.push(tag);
    if (tags.length >= 20) break;
  }
  return tags;
}

function normalizeClickCount(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function normalizeResource(value: unknown): RemoteResource | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const id = cleanText(raw.id, 120);
  if (!id) return null;
  return {
    id,
    title: cleanText(raw.title, 200) || '未命名资源',
    description: cleanText(raw.description, 500),
    tags: normalizeResourceTags(raw.tags),
    modalContent: cleanContent(raw.modalContent),
    imageUrl: safeHttpUrl(raw.imageUrl),
    analyticsKey: cleanText(raw.analyticsKey, 80),
    clickCount: normalizeClickCount(raw.clickCount),
  };
}

function requireSuccessPayload(payload: unknown): Record<string, unknown> {
  const raw = asRecord(payload);
  if (!raw || raw.code !== 0) {
    throw new Error('远端内容响应格式错误');
  }
  return raw;
}

export function normalizeNoticesPayload(payload: unknown): RemoteNotice[] {
  const raw = requireSuccessPayload(payload);
  if (!Array.isArray(raw.notices)) throw new Error('远端公告响应格式错误');
  return raw.notices.map(normalizeNotice).filter((item): item is RemoteNotice => Boolean(item));
}

export function normalizeChangelogsPayload(payload: unknown): RemoteChangelog[] {
  const raw = requireSuccessPayload(payload);
  if (!Array.isArray(raw.changelogs)) throw new Error('远端更新日志响应格式错误');
  return raw.changelogs.map(normalizeChangelog).filter((item): item is RemoteChangelog => Boolean(item));
}

export function normalizeResourcesPayload(payload: unknown): RemoteResource[] {
  const raw = requireSuccessPayload(payload);
  if (!Array.isArray(raw.resources)) throw new Error('远端资源响应格式错误');
  return raw.resources.map(normalizeResource).filter((item): item is RemoteResource => Boolean(item));
}

function normalizeLatestTimestamp(payload: unknown, field: 'latestUpdatedAt' | 'latestPublishedAt'): string {
  const raw = requireSuccessPayload(payload);
  return cleanText(raw[field], 40);
}

function parsePayload(kind: RemoteContentKind, payload: unknown): unknown {
  switch (kind) {
    case 'notices':
      return normalizeNoticesPayload(payload);
    case 'changelogs':
      return normalizeChangelogsPayload(payload);
    case 'resources':
      return normalizeResourcesPayload(payload);
    case 'notices-latest':
      return normalizeLatestTimestamp(payload, 'latestUpdatedAt');
    case 'changelogs-latest':
      return normalizeLatestTimestamp(payload, 'latestPublishedAt');
  }
}

/**
 * 读取远端内容。成功结果缓存 5 分钟；上游失败时在 24 小时内回退旧缓存并标记 stale，
 * 连续失败 30 秒内不重复等待上游超时。
 */
export async function loadRemoteContent<T>(kind: RemoteContentKind, rawQuery = ''): Promise<RemoteFetchResult<T>> {
  const query = kind === 'resources' ? normalizeQuery(rawQuery) : '';
  const cacheKey = `${kind}:${query}`;
  const now = Date.now();
  const cached = contentCache.get(cacheKey);

  if (cached && now - cached.fetchedAt < FRESH_TTL_MS) {
    return { data: cached.data as T, stale: false, fetchedAt: new Date(cached.fetchedAt).toISOString() };
  }

  const staleResult = (): RemoteFetchResult<T> | null => (
    cached && now - cached.fetchedAt < STALE_TTL_MS
      ? { data: cached.data as T, stale: true, fetchedAt: new Date(cached.fetchedAt).toISOString() }
      : null
  );

  const failedAt = failureCache.get(cacheKey);
  if (failedAt && now - failedAt < FAILURE_COOLDOWN_MS) {
    const stale = staleResult();
    if (stale) return stale;
    throw new Error('远端内容服务暂不可用，请稍后重试');
  }

  try {
    const response = await fetch(buildRemoteContentUrl(kind, query), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`远端内容服务返回 HTTP ${response.status}`);
    }
    const payload = await response.json();
    const data = parsePayload(kind, payload);
    const fetchedAt = Date.now();
    contentCache.set(cacheKey, { data, fetchedAt });
    failureCache.delete(cacheKey);
    return { data: data as T, stale: false, fetchedAt: new Date(fetchedAt).toISOString() };
  } catch (error) {
    failureCache.set(cacheKey, Date.now());
    const stale = staleResult();
    if (stale) return stale;
    throw error instanceof Error ? error : new Error('远端内容服务暂不可用');
  }
}

/** 测试用：清空进程内缓存，避免不同用例互相影响。 */
export function resetRemoteContentCache(): void {
  contentCache.clear();
  failureCache.clear();
}
