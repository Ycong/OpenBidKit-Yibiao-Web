// 配图资产存储与引用协议（对应桌面版 workspace 下的 generated-images / imported-images 目录与 yibiao-asset:// 协议）。
// 目录布局与桌面一致：<workspace>/generated-images/<file>、<workspace>/imported-images/<file>。
// 正文里用 yibiao-asset://generated-images/<encodeURIComponent(fileName)> 引用，导出时由 export/images.ts 解析为本地文件。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const GENERATED_IMAGES_BUCKET = 'generated-images';
export const IMPORTED_IMAGES_BUCKET = 'imported-images';

export type AssetBucket = typeof GENERATED_IMAGES_BUCKET | typeof IMPORTED_IMAGES_BUCKET;

const ASSET_BUCKETS: readonly AssetBucket[] = [GENERATED_IMAGES_BUCKET, IMPORTED_IMAGES_BUCKET];

export interface SavedAsset {
  fileName: string;
  filePath: string;
  assetUrl: string;
}

export interface ParsedAssetUrl {
  bucket: AssetBucket;
  relativePath: string;
}

function isAssetBucket(value: string): value is AssetBucket {
  return (ASSET_BUCKETS as readonly string[]).includes(value);
}

export function getGeneratedImagesDir(workspaceDir: string): string {
  return path.join(workspaceDir, GENERATED_IMAGES_BUCKET);
}

export function getImportedImagesDir(workspaceDir: string): string {
  return path.join(workspaceDir, IMPORTED_IMAGES_BUCKET);
}

export function getAssetBucketDir(workspaceDir: string, bucket: AssetBucket): string {
  return bucket === GENERATED_IMAGES_BUCKET ? getGeneratedImagesDir(workspaceDir) : getImportedImagesDir(workspaceDir);
}

export function buildAssetUrl(bucket: AssetBucket, relativePath: string): string {
  const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  return `yibiao-asset://${bucket}/${normalized.split('/').map((segment) => encodeURIComponent(segment)).join('/')}`;
}

/** 解析 yibiao-asset://<bucket>/<relative>；非本协议或未知 bucket 返回 null。 */
export function parseAssetUrl(url: string): ParsedAssetUrl | null {
  const value = String(url || '').trim();
  if (!/^yibiao-asset:\/\//i.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const bucket = parsed.hostname;
  if (!isAssetBucket(bucket)) return null;
  let relativePath: string;
  try {
    relativePath = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  } catch {
    return null;
  }
  if (!relativePath) return null;
  return { bucket, relativePath };
}

/**
 * 把 yibiao-asset:// URL 解析为 workspace 内的绝对路径。
 * 越界（../、绝对路径、符号链接逃逸）或 bucket 未知时返回 null。
 */
export function resolveAssetImagePath(workspaceDir: string, url: string): string | null {
  if (!workspaceDir) return null;
  const parsed = parseAssetUrl(url);
  if (!parsed) return null;
  const baseDir = path.resolve(getAssetBucketDir(workspaceDir, parsed.bucket));
  const resolved = path.resolve(baseDir, parsed.relativePath);
  if (resolved === baseDir || !resolved.startsWith(`${baseDir}${path.sep}`)) return null;
  return resolved;
}

function normalizeExtension(ext: string): string {
  const cleaned = String(ext || 'png').toLowerCase().replace(/^\./, '');
  return cleaned === 'jpeg' ? 'jpg' : cleaned;
}

function timestampForFileName(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

/**
 * 保存生成图到 <workspace>/generated-images/，命名与桌面版一致：<ISO 时间戳>-<uuid>.<ext>。
 * 先写临时文件再 rename，避免半截文件被正文引用。
 */
export function saveGeneratedImage(workspaceDir: string, buffer: Buffer, ext = 'png'): SavedAsset {
  if (!buffer?.length) throw new Error('保存生成图失败：图片内容为空');
  const dir = getGeneratedImagesDir(workspaceDir);
  fs.mkdirSync(dir, { recursive: true });
  const extension = normalizeExtension(ext);
  const fileName = `${timestampForFileName(new Date())}-${crypto.randomUUID()}.${extension}`;
  const filePath = path.join(dir, fileName);
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, buffer);
  fs.renameSync(tempPath, filePath);
  return { fileName, filePath, assetUrl: buildAssetUrl(GENERATED_IMAGES_BUCKET, fileName) };
}
