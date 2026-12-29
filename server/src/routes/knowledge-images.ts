// 图片知识库路由（受保护 + 模块门禁 knowledge-base，全公司共享，与文档知识库一致）。
// 文件夹、图片元数据走 JSON；上传走 multipart（folderId/name/description/tags + 文件 part）；
// 原图与缩略图返回 data URL（同桌面 IPC getDataUrl/getThumbnailUrl 语义，走 Bearer 鉴权）。
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { createKnowledgeBaseStore } from '../knowledge-base/store';
import { collectAssetParts, asString } from '../asset-library/multipart';
import { normalizeKnowledgeImageTags } from '../knowledge-base/images';
import { generateKnowledgeImageThumbnail } from '../knowledge-base/imageThumbnail';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function knowledgeImageRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;
  const store = createKnowledgeBaseStore(prisma);

  const bodyOf = (req: FastifyRequest) => (req as FastifyRequest & { body: unknown }).body as Record<string, unknown> | undefined;
  const paramsOf = (req: FastifyRequest) => (req as FastifyRequest & { params: { folderId?: string; imageId?: string } }).params;
  const queryOf = (req: FastifyRequest) => (req as FastifyRequest & { query: { folderId?: string; q?: string } }).query;
  const fail = (reply: FastifyReply, error: unknown, statusCode = 400) =>
    reply.code(statusCode).send({ success: false, message: errorMessage(error) });

  // 同图片的缩略图懒生成只跑一份（同进程并发去重）；失败静默回退原图。
  const thumbnailJobs = new Map<string, Promise<void>>();
  const ensureThumbnail = (imageId: string): Promise<void> => {
    const running = thumbnailJobs.get(imageId);
    if (running) return running;
    const job = (async () => {
      const source = await store.getImageSourceForThumbnail(imageId);
      if (source.thumbnailPath || source.mimeType === 'image/svg+xml') return;
      const thumbnail = await generateKnowledgeImageThumbnail(source.buffer, source.mimeType);
      if (!thumbnail || !thumbnail.length || thumbnail.length >= source.buffer.length) return;
      await store.saveImageThumbnail(imageId, thumbnail);
    })()
      .catch(() => undefined)
      .finally(() => {
        thumbnailJobs.delete(imageId);
      });
    thumbnailJobs.set(imageId, job);
    return job;
  };

  // GET /knowledge-images/folders → { folders }
  app.get('/knowledge-images/folders', async () => ({ folders: await store.listImageFolders() }));

  // POST /knowledge-images/folders { name } → folder
  app.post('/knowledge-images/folders', async (req, reply) => {
    try {
      return await store.createFolder(bodyOf(req)?.name, 'image');
    } catch (error) {
      return fail(reply, error);
    }
  });

  // PATCH /knowledge-images/folders/:folderId { name } → folder
  app.patch('/knowledge-images/folders/:folderId', async (req, reply) => {
    try {
      return await store.renameFolder(paramsOf(req).folderId || '', bodyOf(req)?.name, 'image');
    } catch (error) {
      return fail(reply, error, 404);
    }
  });

  // DELETE /knowledge-images/folders/:folderId → { success, message }（级联删图片记录与文件）
  app.delete('/knowledge-images/folders/:folderId', async (req, reply) => {
    try {
      return await store.deleteFolder(paramsOf(req).folderId || '', 'image');
    } catch (error) {
      return fail(reply, error, 404);
    }
  });

  // GET /knowledge-images/search?q=... → { images, total }（跨图片文件夹，按名称/描述/文件名/标签匹配）
  app.get('/knowledge-images/search', async (req) => {
    const keyword = queryOf(req).q ?? '';
    const images = await store.searchImages(keyword);
    return { images, total: images.length };
  });

  // GET /knowledge-images?folderId=... → { images }
  app.get('/knowledge-images', async (req, reply) => {
    const folderId = String(queryOf(req).folderId ?? '').trim();
    if (!folderId) return reply.code(400).send({ success: false, message: '请选择图片文件夹' });
    try {
      return { images: await store.listImages(folderId) };
    } catch (error) {
      return fail(reply, error, 404);
    }
  });

  // POST /knowledge-images (multipart) → { image }
  app.post('/knowledge-images', async (req, reply) => {
    try {
      const { fields, files } = await collectAssetParts(req);
      const folderId = asString(fields.folderId).trim();
      if (!folderId) return reply.code(400).send({ success: false, message: '请选择图片文件夹' });
      const upload = files[0];
      if (!upload) return reply.code(400).send({ success: false, message: '请选择要上传的图片' });
      const image = await store.createImage(folderId, {
        buffer: upload.buffer,
        mimeType: upload.mimetype,
        fileName: upload.filename,
        name: fields.name !== undefined ? asString(fields.name) : undefined,
        description: fields.description !== undefined ? asString(fields.description) : undefined,
        tags: fields.tags !== undefined ? normalizeKnowledgeImageTags(fields.tags) : undefined,
      });
      // 后台预生成缩略图；生成失败/浏览器不可用时缩略图接口回退原图。
      void ensureThumbnail(image.id);
      return { image };
    } catch (error) {
      return fail(reply, error);
    }
  });

  // PATCH /knowledge-images/:imageId { name?, description?, tags?, sort_order? } → { image }
  app.patch('/knowledge-images/:imageId', async (req, reply) => {
    try {
      const image = await store.updateImage(paramsOf(req).imageId || '', bodyOf(req) || {});
      return { image };
    } catch (error) {
      return fail(reply, error, 404);
    }
  });

  // DELETE /knowledge-images/:imageId → { success, message, imageId }
  app.delete('/knowledge-images/:imageId', async (req, reply) => {
    try {
      return await store.deleteImage(paramsOf(req).imageId || '');
    } catch (error) {
      return fail(reply, error, 404);
    }
  });

  // GET /knowledge-images/:imageId/data → { dataUrl }（原图 data URL，需登录鉴权）
  app.get('/knowledge-images/:imageId/data', async (req, reply) => {
    try {
      const { dataUrl } = await store.readImageDataUrl(paramsOf(req).imageId || '');
      return { dataUrl };
    } catch (error) {
      return fail(reply, error, 404);
    }
  });

  // GET /knowledge-images/:imageId/thumbnail → { dataUrl }（优先缩略图，缺失时懒生成/回退原图）
  app.get('/knowledge-images/:imageId/thumbnail', async (req, reply) => {
    const imageId = paramsOf(req).imageId || '';
    try {
      await ensureThumbnail(imageId);
      return { dataUrl: await store.readImageThumbnailDataUrl(imageId) };
    } catch (error) {
      return fail(reply, error, 404);
    }
  });
}
