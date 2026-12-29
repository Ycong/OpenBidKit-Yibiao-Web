// 图片知识库的纯校验/路径/标签工具（移植自桌面 knowledgeBaseService 的图片校验与
// knowledgeImageReferences.cjs 的路径边界校验）。不读写数据库，便于单测。
import path from 'node:path';

export const KNOWLEDGE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

export const KNOWLEDGE_IMAGE_EXTENSIONS_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
};

const MIME_BY_IMAGE_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

export interface ValidatedKnowledgeImage {
  buffer: Buffer;
  mimeType: string;
  extension: string;
}

export function normalizeKnowledgeImageMime(value: unknown): string {
  const raw = String(value ?? '').trim().toLowerCase();
  return raw === 'image/jpg' ? 'image/jpeg' : raw;
}

export function knowledgeImageMimeFromFileName(fileName: unknown): string {
  const extension = path.extname(String(fileName ?? '')).toLowerCase();
  return MIME_BY_IMAGE_EXTENSION[extension] || '';
}

/** 通过魔数嗅探栅格图片真实 MIME，无法识别返回 null。 */
export function detectRasterImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  const gifHeader = buffer.subarray(0, 6).toString('latin1');
  if (buffer.length >= 6 && (gifHeader === 'GIF87a' || gifHeader === 'GIF89a')) {
    return 'image/gif';
  }
  if (
    buffer.length >= 12
    && buffer.subarray(0, 4).toString('latin1') === 'RIFF'
    && buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return 'image/bmp';
  }
  return null;
}

/** SVG 是文本格式，通过开头标签嗅探；防止任意文本被当作 SVG 入库。 */
export function isSvgImageContent(buffer: Buffer): boolean {
  const head = buffer.subarray(0, Math.min(buffer.length, 2048)).toString('utf-8').trim();
  return head.startsWith('<') && /<svg[\s>]/i.test(head);
}

/**
 * 校验上传图片：大小、MIME 白名单、内容与声明 MIME 一致。
 * 浏览器上传的 part MIME 可能是 application/octet-stream，此时仅允许按文件扩展名回退推断。
 */
export function validateKnowledgeImageBuffer(
  buffer: Buffer,
  declaredMime: unknown,
  fileName?: unknown,
): ValidatedKnowledgeImage {
  let mimeType = normalizeKnowledgeImageMime(declaredMime);
  if (!Object.prototype.hasOwnProperty.call(KNOWLEDGE_IMAGE_EXTENSIONS_BY_MIME, mimeType)) {
    mimeType = knowledgeImageMimeFromFileName(fileName);
    if (!mimeType) throw new Error('不支持的图片格式');
  }
  if (!buffer || !buffer.length) throw new Error('图片内容为空');
  if (buffer.length > KNOWLEDGE_IMAGE_MAX_BYTES) {
    throw new Error(`图片大小超过 20MB 限制（当前 ${Math.round(buffer.length / 1024 / 1024)}MB）`);
  }
  if (mimeType === 'image/svg+xml') {
    if (!isSvgImageContent(buffer)) throw new Error('图片格式与内容不符');
  } else if (detectRasterImageMime(buffer) !== mimeType) {
    throw new Error('图片格式与内容不符');
  }
  return { buffer, mimeType, extension: KNOWLEDGE_IMAGE_EXTENSIONS_BY_MIME[mimeType] };
}

/** 标签统一为去空白、去重（不区分大小写）、保序的字符串数组。 */
export function normalizeKnowledgeImageTags(value: unknown): string[] {
  const rawList: unknown[] = Array.isArray(value)
    ? value.flatMap((item) => (typeof item === 'string' ? item.split(/[,，\n]/) : [item]))
    : typeof value === 'string'
      ? value.split(/[,，\n]/)
      : [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of rawList) {
    const tag = String(item ?? '').trim().slice(0, 100);
    if (!tag) continue;
    const key = tag.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= 100) break;
  }
  return tags;
}

export function parseKnowledgeImageTags(tagsJson: unknown): string[] {
  if (Array.isArray(tagsJson)) return normalizeKnowledgeImageTags(tagsJson);
  if (typeof tagsJson !== 'string' || !tagsJson.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(tagsJson);
    return Array.isArray(parsed) ? normalizeKnowledgeImageTags(parsed) : [];
  } catch {
    return [];
  }
}

/** 校验相对路径位于 scopeRoot 内；含 .. 段或越界时返回 null。 */
export function resolveScopedKnowledgePath(scopeRoot: string, candidatePath: string): string | null {
  if (typeof candidatePath !== 'string' || candidatePath.length === 0) return null;
  if (typeof scopeRoot !== 'string' || scopeRoot.length === 0) return null;
  const root = path.resolve(scopeRoot);
  const hasParentSegment = candidatePath
    .split(/[\\/]+/)
    .some((segment) => segment === '..');
  if (hasParentSegment) return null;
  const resolved = path.resolve(root, candidatePath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

/** 判断 child 是否严格位于 parent 目录内（不等于 parent 自身）。 */
export function isPathInsideDirectory(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function imageDirectoryFromFilePath(filePath: unknown): string {
  const normalized = String(filePath ?? '').replace(/\\/g, '/');
  const directory = path.posix.dirname(normalized);
  if (!normalized || directory === '.' || directory === '/') return '';
  return directory;
}
