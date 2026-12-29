// 通用图片附件的纯校验/展示助手（不依赖浏览器网络层，可在 Node 测试中直接引用）。
export const AI_IMAGE_MAX_COUNT = 6;
export const AI_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const AI_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']);
const ALLOWED_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);

export interface ImageAttachmentDraft {
  key: string;
  file: File;
  previewUrl: string;
  name: string;
  size: number;
}

export interface ImageAttachmentValidation {
  accepted: File[];
  errors: string[];
}

function fileExtension(name: string): string {
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1).toLowerCase() : '';
}

export function isSupportedAiImageFile(file: File): boolean {
  const mime = String(file.type || '').toLowerCase();
  if (mime) return ALLOWED_MIME_TYPES.has(mime);
  return ALLOWED_EXTENSIONS.has(fileExtension(file.name || ''));
}

export function formatAiImageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function validateAiImageFileList(files: File[], existingCount = 0): ImageAttachmentValidation {
  const accepted: File[] = [];
  const errors: string[] = [];
  let nextCount = existingCount;
  for (const file of files) {
    if (!file) continue;
    if (!isSupportedAiImageFile(file)) {
      errors.push(`${file.name || '图片'}：格式不支持，仅支持 PNG、JPEG、WebP、GIF、BMP`);
      continue;
    }
    if (!file.size) {
      errors.push(`${file.name || '图片'}：图片内容为空`);
      continue;
    }
    if (file.size > AI_IMAGE_MAX_BYTES) {
      errors.push(`${file.name || '图片'}：单张不能超过 ${formatAiImageSize(AI_IMAGE_MAX_BYTES)}`);
      continue;
    }
    if (nextCount >= AI_IMAGE_MAX_COUNT) {
      errors.push(`最多上传 ${AI_IMAGE_MAX_COUNT} 张图片`);
      break;
    }
    accepted.push(file);
    nextCount += 1;
  }
  return { accepted, errors };
}
