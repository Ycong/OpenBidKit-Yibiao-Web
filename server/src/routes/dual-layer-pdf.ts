// 双层 PDF / 离线 OCR 路由（受保护、项目作用域，requireProject 已挂 req.projectId）。
// 文件、状态均按项目工作区隔离；OCR 模型包是服务器级依赖，仅管理员可上传。
import fs from 'node:fs';
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import { getProjectId, getUser } from '../auth/middleware';
import { collectRawUploads } from '../document/multipart';
import { createDualLayerPdfService, type DualLayerPdfService } from '../dual-layer-pdf/service';

const PDF_MIME = 'application/pdf';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function contentDisposition(filename: string, fallbackName = 'dual-layer.pdf'): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || fallbackName;
  const encoded = encodeURIComponent(filename).replace(/['()]/g, escape).replace(/\*/g, '%2A');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function buildDualLayerPdfRoutes(service: DualLayerPdfService) {
  return async function dualLayerPdfRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
    const bodyOf = (req: FastifyRequest): Record<string, unknown> => {
      const body = (req as FastifyRequest & { body: unknown }).body;
      return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    };
    const itemIdOf = (req: FastifyRequest): string => String(bodyOf(req).itemId || '').trim();
    const fail = (reply: FastifyReply, error: unknown, fallback: string, code = 400): FastifyReply =>
      reply.code(code).send({ error: errorMessage(error, fallback) });

    app.get('/dual-layer-pdf/state', async (req) => service.getState(getProjectId(req)));

    app.get('/dual-layer-pdf/environment', async () => service.getEnvironment());

    app.post('/dual-layer-pdf/files', async (req, reply) => {
      const { files, errors } = await collectRawUploads(req);
      if (!files.length) {
        return reply.code(422).send({ error: errors[0] || '未选择文件' });
      }
      try {
        const result = await service.uploadFiles(getProjectId(req), files);
        if (!result.items.length) {
          return reply.code(422).send({ error: result.errors.join('；') || '文件校验失败', errors: result.errors });
        }
        return result;
      } catch (error) {
        return fail(reply, error, '上传文件失败');
      }
    });

    app.post('/dual-layer-pdf/start', async (req, reply) => {
      try {
        return await service.start(getProjectId(req));
      } catch (error) {
        const message = errorMessage(error, '开始转换失败');
        return reply.code(/正在运行/.test(message) ? 409 : 400).send({ error: message });
      }
    });

    app.post('/dual-layer-pdf/cancel', async (req, reply) => {
      try {
        return await service.cancel(getProjectId(req));
      } catch (error) {
        return fail(reply, error, '取消失败');
      }
    });

    app.post('/dual-layer-pdf/retry', async (req, reply) => {
      const itemId = itemIdOf(req);
      if (!itemId) return reply.code(400).send({ error: '缺少 itemId' });
      try {
        return await service.retryItem(getProjectId(req), itemId);
      } catch (error) {
        const message = errorMessage(error, '重试失败');
        return reply.code(/正在运行/.test(message) ? 409 : 400).send({ error: message });
      }
    });

    app.post('/dual-layer-pdf/remove', async (req, reply) => {
      const itemId = itemIdOf(req);
      if (!itemId) return reply.code(400).send({ error: '缺少 itemId' });
      try {
        return await service.removeItem(getProjectId(req), itemId);
      } catch (error) {
        return fail(reply, error, '移除失败');
      }
    });

    app.post('/dual-layer-pdf/clear', async (req, reply) => {
      try {
        return await service.clear(getProjectId(req));
      } catch (error) {
        return fail(reply, error, '清空列表失败');
      }
    });

  app.post('/dual-layer-pdf/options', async (req, reply) => {
    const body = bodyOf(req);
    const hasOcrEnabled = body.ocrEnabled !== undefined;
    const hasPdfEnabled = body.pdfEnabled !== undefined;
    const hasImageZipEnabled = body.imageZipEnabled !== undefined;
    if (!hasOcrEnabled && !hasPdfEnabled && !hasImageZipEnabled) {
      return reply.code(400).send({ error: '请至少提供 ocrEnabled、pdfEnabled 或 imageZipEnabled' });
    }
    if (hasOcrEnabled && typeof body.ocrEnabled !== 'boolean') {
      return reply.code(400).send({ error: 'ocrEnabled 必须是布尔值' });
    }
    if (hasPdfEnabled && typeof body.pdfEnabled !== 'boolean') {
      return reply.code(400).send({ error: 'pdfEnabled 必须是布尔值' });
    }
    if (hasImageZipEnabled && typeof body.imageZipEnabled !== 'boolean') {
      return reply.code(400).send({ error: 'imageZipEnabled 必须是布尔值' });
    }
    try {
      return await service.setOptions(getProjectId(req), {
        ...(hasOcrEnabled ? { ocrEnabled: body.ocrEnabled as boolean } : {}),
        ...(hasPdfEnabled ? { pdfEnabled: body.pdfEnabled as boolean } : {}),
        ...(hasImageZipEnabled ? { imageZipEnabled: body.imageZipEnabled as boolean } : {}),
      });
      } catch (error) {
        const message = errorMessage(error, '保存参数失败');
        return reply.code(/运行中/.test(message) ? 409 : 400).send({ error: message });
      }
    });

  app.get('/dual-layer-pdf/download/:itemId', async (req, reply) => {
      try {
        const itemId = String((req.params as { itemId?: string }).itemId || '').trim();
        if (!itemId) return reply.code(400).send({ error: '缺少 itemId' });
        const file = await service.resolveDownload(getProjectId(req), itemId);
        const stat = await fs.promises.stat(file.path);
        reply
          .header('Content-Type', PDF_MIME)
          .header('Content-Length', String(stat.size))
          .header('Content-Disposition', contentDisposition(file.fileName))
          .header('Cache-Control', 'no-store');
        return reply.send(fs.createReadStream(file.path));
      } catch (error) {
        return fail(reply, error, '下载失败', 404);
      }
  });

  // 逐页图片 ZIP 下载：每页一张 150dpi JPG，文件名按页码排序。
  app.get('/dual-layer-pdf/download/:itemId/images', async (req, reply) => {
    try {
      const itemId = String((req.params as { itemId?: string }).itemId || '').trim();
      if (!itemId) return reply.code(400).send({ error: '缺少 itemId' });
      const file = await service.resolveImageZipDownload(getProjectId(req), itemId);
      const stat = await fs.promises.stat(file.path);
      reply
        .header('Content-Type', 'application/zip')
        .header('Content-Length', String(stat.size))
        .header('Content-Disposition', contentDisposition(file.fileName, 'page-images.zip'))
        .header('Cache-Control', 'no-store');
      return reply.send(fs.createReadStream(file.path));
    } catch (error) {
      return fail(reply, error, '下载逐页图片失败', 404);
    }
  });

    // 上传 OCR 依赖包（ocr-v1 zip）：服务器级配置，仅管理员，影响所有项目。
    app.post('/dual-layer-pdf/ocr-package', async (req, reply) => {
      const user = getUser(req);
      if (user.role !== 'admin') return reply.code(403).send({ error: '只有管理员可以安装文字识别组件' });
      const { files, errors } = await collectRawUploads(req);
      const file = files.find((entry) => entry.ext === '.zip') || files[0];
      if (!file) return reply.code(422).send({ error: errors[0] || '未选择 OCR 依赖包（zip）' });
      if (file.ext !== '.zip') return reply.code(422).send({ error: 'OCR 依赖包必须是 zip 文件' });
      try {
        return await service.installOcrPackage(file.buffer);
      } catch (error) {
        return reply.code(400).send({ error: errorMessage(error, 'OCR 依赖包安装失败') });
      }
    });
  };
}

export async function dualLayerPdfRoutes(app: FastifyInstance, opts: FastifyPluginOptions): Promise<void> {
  await buildDualLayerPdfRoutes(createDualLayerPdfService())(app, opts);
}
