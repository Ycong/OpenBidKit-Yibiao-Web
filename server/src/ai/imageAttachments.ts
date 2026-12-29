// 通用多模态图片附件：浏览器上传的图片只落临时目录（不写项目状态 / 不入库），
// 请求或正文任务结束后清理。附件按“项目”或“当前用户”隔离，引用时必须通过同作用域解析。
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { getDataDir } from '../document/paths';

export const AI_IMAGE_MAX_COUNT = 6;
export const AI_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const AI_IMAGE_TTL_MS = 2 * 60 * 60 * 1000;
export const AI_IMAGE_ALLOWED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

export interface AiImageAttachmentScope {
  /** project：正文任务 / 有项目上下文的通用请求；user：无项目上下文的通用请求。 */
  kind: 'project' | 'user';
  id: number;
  /** 测试可注入独立目录；生产使用 YIBIAO_DATA_DIR。 */
  dataDir?: string;
}

export interface AiImageUpload {
  filename: string;
  mimetype?: string;
  buffer: Buffer;
}

export interface AiImageAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
}

export interface ResolvedAiImageAttachment extends AiImageAttachment {
  path: string;
}

interface StoredAiImageMeta extends AiImageAttachment {
  file: string;
  created_at: string;
}

const ATTACHMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function attachmentError(message: string, status = 400): Error & { status: number } {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}

export function normalizeAiImageAttachmentIds(value: unknown): string[] {
  const source = Array.isArray(value) ? value : [];
  const ids = source.map((item) => String(item || '').trim()).filter(Boolean);
  return [...new Set(ids)].slice(0, AI_IMAGE_MAX_COUNT);
}

/** 收集通用 AI 消息里引用到的附件 id（按出现顺序去重）。 */
export function collectAttachmentPartIds(messages: unknown): string[] {
  if (!Array.isArray(messages)) return [];
  const ids = new Set<string>();
  for (const message of messages) {
    const content = (message as { content?: unknown })?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const attachmentPart = part as { type?: string; id?: unknown };
      if (attachmentPart?.type === 'attachment') ids.add(String(attachmentPart.id || ''));
    }
  }
  return [...ids];
}

export function aiImageScopeDir(scope: AiImageAttachmentScope): string {
  const root = path.join(scope.dataDir || getDataDir(), 'tmp', 'ai-attachments');
  return scope.kind === 'project'
    ? path.join(root, 'projects', String(scope.id))
    : path.join(root, 'users', String(scope.id));
}

/** 读取 multipart 图片 part；route 层已注册 multipart，这里按附件上限限制单文件大小与数量。 */
export async function collectAiImageUploadParts(req: FastifyRequest): Promise<AiImageUpload[]> {
  const multipartReq = req as unknown as {
    parts(options?: Record<string, unknown>): AsyncIterable<{
      filename?: string;
      mimetype?: string;
      file?: { truncated?: boolean };
      toBuffer(): Promise<Buffer>;
    }>;
  };
  const uploads: AiImageUpload[] = [];
  const parts = multipartReq.parts({
    limits: { fileSize: AI_IMAGE_MAX_BYTES, files: AI_IMAGE_MAX_COUNT, fields: 20, parts: 26 },
  });
  for await (const part of parts) {
    if (typeof part.filename !== 'string') continue;
    if (uploads.length >= AI_IMAGE_MAX_COUNT) {
      throw attachmentError(`最多上传 ${AI_IMAGE_MAX_COUNT} 张图片`);
    }
    let buffer: Buffer;
    try {
      buffer = await part.toBuffer();
    } catch {
      throw attachmentError(`单张图片不能超过 ${Math.round(AI_IMAGE_MAX_BYTES / 1024 / 1024)}MB`);
    }
    if (part.file?.truncated || buffer.length > AI_IMAGE_MAX_BYTES) {
      throw attachmentError(`单张图片不能超过 ${Math.round(AI_IMAGE_MAX_BYTES / 1024 / 1024)}MB`);
    }
    uploads.push({ filename: part.filename, mimetype: part.mimetype, buffer });
  }
  if (!uploads.length) throw attachmentError('请选择要上传的图片');
  return uploads;
}

function normalizeImageUpload(upload: AiImageUpload): { name: string; ext: string; mime: string } {
  const name = path.basename(String(upload.filename || '')).replace(/[\u0000-\u001f]/g, '').slice(0, 120) || 'image';
  const ext = path.extname(name).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (!mime) {
    throw attachmentError(`不支持的图片格式（${ext || '无扩展名'}）：仅支持 PNG、JPEG、WebP、GIF、BMP`);
  }
  if (!upload.buffer?.length) throw attachmentError(`图片内容为空：${name}`);
  if (upload.buffer.length > AI_IMAGE_MAX_BYTES) {
    throw attachmentError(`单张图片不能超过 ${Math.round(AI_IMAGE_MAX_BYTES / 1024 / 1024)}MB`);
  }
  return { name, ext, mime };
}

/** 清理超过 TTL 的遗留附件（上传成功时顺带清扫当前作用域）。 */
export async function cleanupExpiredAiImageAttachments(
  scope: AiImageAttachmentScope,
  now = Date.now(),
  ttlMs = AI_IMAGE_TTL_MS,
): Promise<void> {
  const dir = aiImageScopeDir(scope);
  let entries: string[] = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const filePath = path.join(dir, entry);
    try {
      const stat = await fs.stat(filePath);
      if (stat.isFile() && now - stat.mtimeMs > ttlMs) await fs.rm(filePath, { force: true });
    } catch {
      // 清理失败不阻塞上传。
    }
  }
}

export async function saveAiImageAttachments(
  scope: AiImageAttachmentScope,
  uploads: AiImageUpload[],
): Promise<AiImageAttachment[]> {
  if (!uploads.length) throw attachmentError('请选择要上传的图片');
  if (uploads.length > AI_IMAGE_MAX_COUNT) throw attachmentError(`最多上传 ${AI_IMAGE_MAX_COUNT} 张图片`);
  const normalized = uploads.map(normalizeImageUpload);
  const dir = aiImageScopeDir(scope);
  await fs.mkdir(dir, { recursive: true });
  await cleanupExpiredAiImageAttachments(scope);
  const saved: AiImageAttachment[] = [];
  for (const [index, upload] of uploads.entries()) {
    const { name, ext, mime } = normalized[index];
    const id = randomUUID();
    const meta: StoredAiImageMeta = {
      id,
      name,
      mime,
      size: upload.buffer.length,
      file: `${id}${ext}`,
      created_at: new Date().toISOString(),
    };
    await fs.writeFile(path.join(dir, meta.file), upload.buffer);
    await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(meta), 'utf8');
    saved.push({ id, name, mime, size: meta.size });
  }
  return saved;
}

async function readStoredMeta(dir: string, id: string): Promise<StoredAiImageMeta | null> {
  try {
    const raw = await fs.readFile(path.join(dir, `${id}.json`), 'utf8');
    const meta = JSON.parse(raw) as StoredAiImageMeta;
    if (!meta || meta.id !== id || typeof meta.file !== 'string' || path.basename(meta.file) !== meta.file) return null;
    return meta;
  } catch {
    return null;
  }
}

export async function resolveAiImageAttachments(
  scope: AiImageAttachmentScope,
  idsValue: unknown,
): Promise<ResolvedAiImageAttachment[]> {
  const ids = normalizeAiImageAttachmentIds(idsValue);
  const dir = aiImageScopeDir(scope);
  const resolved: ResolvedAiImageAttachment[] = [];
  for (const id of ids) {
    if (!ATTACHMENT_ID_PATTERN.test(id)) {
      throw attachmentError('图片附件编号无效，请重新上传');
    }
    const meta = await readStoredMeta(dir, id);
    if (!meta) throw attachmentError('图片附件不存在或已过期，请重新上传');
    const filePath = path.join(dir, meta.file);
    try {
      await fs.access(filePath);
    } catch {
      throw attachmentError(`图片附件不存在或已过期：${meta.name}，请重新上传`);
    }
    resolved.push({ id: meta.id, name: meta.name, mime: meta.mime, size: meta.size, path: filePath });
  }
  return resolved;
}

/** 删除附件本体 + 元数据；不存在时静默。 */
export async function deleteAiImageAttachments(scope: AiImageAttachmentScope, idsValue: unknown): Promise<void> {
  const ids = normalizeAiImageAttachmentIds(idsValue);
  if (!ids.length) return;
  const dir = aiImageScopeDir(scope);
  for (const id of ids) {
    if (!ATTACHMENT_ID_PATTERN.test(id)) continue;
    const meta = await readStoredMeta(dir, id);
    if (meta) {
      await fs.rm(path.join(dir, meta.file), { force: true }).catch(() => undefined);
    } else {
      // 元数据缺失时按 id 前缀兜底清理同目录残留文件。
      const entries = await fs.readdir(dir).catch(() => [] as string[]);
      await Promise.all(entries
        .filter((entry) => entry.startsWith(`${id}.`) && entry !== `${id}.json`)
        .map((entry) => fs.rm(path.join(dir, entry), { force: true }).catch(() => undefined)));
    }
    await fs.rm(path.join(dir, `${id}.json`), { force: true }).catch(() => undefined);
  }
}

/**
 * 通用 AI 路由：把客户端消息中的 { type: 'attachment', id } 解析为服务端临时文件
 * 的 local_image 内容块；返回实际引用的附件 id 供请求结束后清理。
 */
export async function materializeAttachmentParts(
  scope: AiImageAttachmentScope,
  messages: unknown,
): Promise<{ messages: unknown; attachmentIds: string[] }> {
  if (!Array.isArray(messages)) return { messages, attachmentIds: [] };
  const ids = collectAttachmentPartIds(messages);
  if (!ids.length) return { messages, attachmentIds: [] };
  const resolved = await resolveAiImageAttachments(scope, ids);
  const pathById = new Map(resolved.map((item) => [item.id, item.path]));
  const nextMessages = messages.map((message) => {
    const content = (message as { content?: unknown })?.content;
    if (!Array.isArray(content)) return message;
    let changed = false;
    const nextContent = content.map((part) => {
      const attachmentPart = part as { type?: string; id?: unknown; detail?: unknown };
      if (attachmentPart?.type !== 'attachment') return part;
      const id = String(attachmentPart.id || '');
      const filePath = pathById.get(id);
      if (!filePath) throw attachmentError('图片附件不存在或已过期，请重新上传');
      changed = true;
      return {
        type: 'local_image',
        path: filePath,
        ...(attachmentPart.detail ? { detail: attachmentPart.detail } : {}),
      };
    });
    return changed ? { ...(message as Record<string, unknown>), content: nextContent } : message;
  });
  return { messages: nextMessages, attachmentIds: resolved.map((item) => item.id) };
}

export function buildImageAttachmentMessage(
  attachments: ResolvedAiImageAttachment[],
  text = `用户上传了 ${attachments.length} 张参考图片，请结合图片内容完成本次正文生成或修改；图片仅作为参考素材，不要编造图片中不存在的信息。`,
): Record<string, unknown> {
  return {
    role: 'user',
    content: [
      { type: 'text', text },
      ...attachments.map((item) => ({
        type: 'local_image',
        path: item.path,
        detail: 'high',
      })),
    ],
  };
}

/** 正文任务：把参考图片插到最后一条用户指令之前，保留“最后一条是任务指令”的语义。 */
export function injectImageAttachmentMessage(
  messages: unknown[],
  attachments: ResolvedAiImageAttachment[],
): any[] {
  const source = Array.isArray(messages) ? messages : [];
  if (!attachments.length) return source;
  const imageMessage = buildImageAttachmentMessage(attachments);
  let insertAt = -1;
  for (let index = source.length - 1; index >= 0; index -= 1) {
    if ((source[index] as { role?: string })?.role === 'user') {
      insertAt = index;
      break;
    }
  }
  const next = [...source];
  if (insertAt >= 0) next.splice(insertAt, 0, imageMessage);
  else next.push(imageMessage);
  return next;
}
