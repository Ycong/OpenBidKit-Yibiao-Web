// 公告图片代理缓存（对应桌面 noticeMediaCacheService.cjs 的 Web 版）：
// 远端公告图床在内网可能无法直连，服务端用受控签名 URL 代理当前公告图片并落盘缓存；
// 仅代理当前 notices 中声明的 image 公告，不接受任意 URL，避免成为开放代理。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataDir } from '../document/paths';
import type { RemoteNotice, RemoteNoticeMedia } from './service';

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

export interface CachedNoticeImage {
  buffer: Buffer;
  contentType: string;
  fromCache: boolean;
}

function secret(): string {
  const value = String(process.env.JWT_SECRET || '').trim();
  if (value.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
  return value;
}

function hmac(value: string): string {
  return crypto.createHmac('sha256', secret()).update(value).digest('base64url');
}

/** 生成绑定公告 id、带过期时间的媒体访问令牌（供 <img> 直接使用）。 */
export function signNoticeMediaToken(noticeId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ id: noticeId, exp: now + TOKEN_TTL_MS }), 'utf8').toString('base64url');
  return `${payload}.${hmac(payload)}`;
}

/** 校验签名与过期时间；失败返回空串。 */
export function verifyNoticeMediaToken(token: string, now = Date.now()): string {
  const raw = String(token || '').trim();
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return '';
  const payload = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  const expected = hmac(payload);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return '';
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { id?: unknown; exp?: unknown };
    if (typeof parsed.id !== 'string' || !parsed.id.trim()) return '';
    if (typeof parsed.exp !== 'number' || parsed.exp <= now) return '';
    return parsed.id;
  } catch {
    return '';
  }
}

/** 公告图片的受控代理地址；视频仍走原远端地址。 */
export function proxiedNoticeMediaUrl(noticeId: string, now = Date.now()): string {
  const token = signNoticeMediaToken(noticeId, now);
  return `/api/remote-content/notices/${encodeURIComponent(noticeId)}/media?token=${encodeURIComponent(token)}`;
}

/** 返回给前端的公告副本：仅图片公告改写 media.url 为代理地址。 */
export function withProxiedNoticeMedia(notice: RemoteNotice, now = Date.now()): RemoteNotice {
  if (notice.noticeType !== 'image' || !notice.media || notice.media.kind !== 'image') return notice;
  return {
    ...notice,
    media: { ...notice.media, url: proxiedNoticeMediaUrl(notice.id, now) },
  };
}

function cacheSegment(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function location(noticeId: string, cacheRoot?: string) {
  const root = cacheRoot || path.join(getDataDir(), 'remote-content', 'notice-media');
  const dir = path.join(root, cacheSegment(noticeId));
  return { dir, manifestPath: path.join(dir, 'complete.json'), mediaPath: path.join(dir, 'media') };
}

interface CacheManifest {
  noticeId: string;
  url: string;
  contentType: string;
  byteLength: number;
  fetchedAt: string;
}

async function readManifest(manifestPath: string): Promise<CacheManifest | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Partial<CacheManifest>;
    if (!parsed.url || !parsed.contentType || !Number.isFinite(parsed.byteLength)) return null;
    return parsed as CacheManifest;
  } catch {
    return null;
  }
}

async function readCached(cache: { manifestPath: string; mediaPath: string }, mediaUrl: string): Promise<CachedNoticeImage | null> {
  const manifest = await readManifest(cache.manifestPath);
  if (!manifest || manifest.url !== mediaUrl) return null;
  try {
    const stat = await fs.stat(cache.mediaPath);
    if (!stat.isFile() || stat.size <= 0 || stat.size !== manifest.byteLength) return null;
    return { buffer: await fs.readFile(cache.mediaPath), contentType: manifest.contentType, fromCache: true };
  } catch {
    return null;
  }
}

async function fetchImage(mediaUrl: string, fetchImpl: typeof fetch): Promise<{ buffer: Buffer; contentType: string }> {
  const response = await fetchImpl(mediaUrl, {
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { Accept: 'image/*;q=0.9,*/*;q=0.1' },
  });
  if (!response.ok) throw new Error(`公告图片下载失败：HTTP ${response.status}`);
  const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!contentType.startsWith('image/')) throw new Error('公告媒体不是受支持的图片类型');
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > MAX_IMAGE_BYTES) throw new Error('公告图片超过大小限制');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new Error('公告图片内容为空');
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('公告图片超过大小限制');
  return { buffer, contentType };
}

const inflight = new Map<string, Promise<CachedNoticeImage>>();

/**
 * 取得当前公告图片（缓存命中直接读盘；过期/换图则重新下载）。
 * 下载失败且存在同一 URL 的旧缓存时返回旧缓存，保证弱网下仍可展示。
 */
export async function loadNoticeImage(
  notice: Pick<RemoteNotice, 'id' | 'noticeType' | 'media'>,
  options: { fetchImpl?: typeof fetch; cacheRoot?: string; now?: () => number } = {},
): Promise<CachedNoticeImage> {
  const media: RemoteNoticeMedia | null = notice.noticeType === 'image' ? notice.media : null;
  if (!media || media.kind !== 'image') throw new Error('该公告没有可代理的图片');
  const mediaUrl = String(media.url || '').trim();
  if (!/^https?:\/\//i.test(mediaUrl)) throw new Error('公告图片地址无效');
  const cache = location(notice.id, options.cacheRoot);
  const cached = await readCached(cache, mediaUrl);
  if (cached) return cached;
  const fetchImpl = options.fetchImpl || fetch;
  const key = `${cache.dir}|${mediaUrl}`;
  let pending = inflight.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const fetched = await fetchImage(mediaUrl, fetchImpl);
        const fetchedAt = new Date((options.now || Date.now)()).toISOString();
        await fs.mkdir(cache.dir, { recursive: true });
        const suffix = crypto.randomUUID();
        const tempMedia = `${cache.mediaPath}.${suffix}.part`;
        const tempManifest = `${cache.manifestPath}.${suffix}.part`;
        try {
          await fs.writeFile(tempMedia, fetched.buffer);
          await fs.rename(tempMedia, cache.mediaPath);
          const manifest: CacheManifest = {
            noticeId: notice.id,
            url: mediaUrl,
            contentType: fetched.contentType,
            byteLength: fetched.buffer.length,
            fetchedAt,
          };
          await fs.writeFile(tempManifest, JSON.stringify(manifest), 'utf8');
          await fs.rename(tempManifest, cache.manifestPath);
        } finally {
          await fs.rm(tempMedia, { force: true }).catch(() => undefined);
          await fs.rm(tempManifest, { force: true }).catch(() => undefined);
        }
        return { buffer: fetched.buffer, contentType: fetched.contentType, fromCache: false };
      } catch (error) {
        const stale = await readCached(cache, mediaUrl);
        if (stale) return { ...stale, fromCache: true };
        throw error;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, pending);
  }
  return pending;
}

/** 测试用：清空并发下载表。 */
export function resetNoticeMediaInflight(): void {
  inflight.clear();
}
