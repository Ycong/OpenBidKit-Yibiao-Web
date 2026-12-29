// 通用图片附件前端助手：草稿预览与上传（不上传 base64 到项目状态）。
// 真正上传在提交时发生，服务端返回临时附件 id，结束时自动清理。
import { aiApi } from '../api/ai';
import type { ImageAttachmentDraft } from './imageAttachmentValidation';

export * from './imageAttachmentValidation';

function readPreviewUrl(file: File): Promise<string> {
  return new Promise((resolve) => {
    if (typeof FileReader === 'undefined') {
      resolve('');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

export async function createImageAttachmentDraft(file: File): Promise<ImageAttachmentDraft> {
  const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return {
    key,
    file,
    previewUrl: await readPreviewUrl(file),
    name: file.name || '图片',
    size: file.size,
  };
}

export async function uploadImageAttachmentDrafts(drafts: ImageAttachmentDraft[]): Promise<string[]> {
  if (!drafts.length) return [];
  const uploaded = await aiApi.uploadAttachments(drafts.map((draft) => draft.file));
  if (uploaded.length !== drafts.length) {
    throw new Error('图片上传结果不完整，请重试');
  }
  return uploaded.map((item) => item.id);
}

export async function releaseImageAttachments(ids: string[]): Promise<void> {
  await Promise.all(ids.map((id) => aiApi.deleteAttachment(id)));
}
