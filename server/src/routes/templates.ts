import type { FastifyInstance, FastifyPluginOptions, FastifyRequest, FastifyReply } from 'fastify';
import type { JwtPayload } from '../auth/middleware';
import type { PrismaClient } from '@prisma/client';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createTemplateStore } from '../templates/store';
import { createWorkspacePaths } from '../document/paths';
import { getOpenXmlHelperService } from '../openxml/service';
import { buildDocxResult } from '../export/docxBuilder';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// 受保护路由（需登录 + template-settings 模块门禁）：导出模板 CRUD + 共享开关。
// GET    /api/templates         → 列表（普通用户=自己+共享；admin=全量）
// GET    /api/templates/:id     → 取单个（null 表示不存在或无权读）
// POST   /api/templates         → 新建（body=模板 config；可选 is_shared:boolean，admin 默认 true）
// PUT    /api/templates/:id     → 更新（创建者+admin）
// DELETE /api/templates/:id     → 删除（创建者+admin）
// PATCH  /api/templates/:id/share → 翻共享开关（admin only）
export async function templateRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;
  const store = createTemplateStore(prisma);

  function userOf(req: FastifyRequest) {
    const u = (req as FastifyRequest & { user: JwtPayload }).user;
    return { id: u.id, role: u.role };
  }

  // 模板设置页 Word 实时预览：优先用 OpenXmlHelper 生成真实样张；不可用/失败时降级 docxBuilder。
  // 入参：{ html: string, export_format?: object }（兼容 exportFormat / config 别名）。
  app.post('/templates/render-preview', { bodyLimit: 10 * 1024 * 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req as FastifyRequest & { body: any }).body ?? {};
    const html = typeof body.html === 'string' ? body.html : '';
    if (!html.trim()) {
      return reply.code(400).send({ error: '缺少要预览的 HTML 内容' });
    }
    const rawFormat = body.export_format ?? body.exportFormat ?? body.config ?? null;
    const exportFormat = rawFormat && typeof rawFormat === 'object' && !Array.isArray(rawFormat)
      ? rawFormat as Record<string, unknown>
      : {};
    const user = userOf(req);
    const previewKey = createHash('sha256')
      .update(html)
      .update('\0')
      .update(JSON.stringify(exportFormat))
      .digest('hex');
    const paths = createWorkspacePaths(user.id);
    let fallbackReason = '';
    try {
      await fs.mkdir(paths.workspaceDir, { recursive: true });
      const helper = getOpenXmlHelperService();
      if (!helper.isAvailable()) {
        fallbackReason = 'openxml-unavailable';
        throw new Error('OpenXmlHelper 不可用');
      }
      const result = await helper.createRestrictedHtmlDocx(paths.workspaceDir, html, exportFormat, { timeoutMs: 120000 });
      return reply
        .header('Content-Type', DOCX_MIME)
        .header('Content-Disposition', 'inline; filename="template-preview.docx"')
        .header('Content-Length', String(result.bytes.length))
        .header('Cache-Control', 'no-store')
        .header('X-Preview-Engine', 'openxml')
        .header('X-Preview-Key', previewKey)
        .send(result.bytes);
    } catch (error) {
      if (!fallbackReason) fallbackReason = 'openxml-failed';
      req.log.warn({ err: error, userId: user.id }, 'templates/render-preview openxml failed, fallback to docxBuilder');
    }
    try {
      const result = await buildDocxResult({
        project_name: '',
        outline: [{ id: '1', title: '模板样式预览', content: html }],
        export_format: exportFormat,
      }, { warnings: [] });
      return reply
        .header('Content-Type', DOCX_MIME)
        .header('Content-Disposition', 'inline; filename="template-preview.docx"')
        .header('Content-Length', String(result.buffer.length))
        .header('Cache-Control', 'no-store')
        .header('X-Preview-Engine', 'docx-builder')
        .header('X-Preview-Fallback', fallbackReason)
        .header('X-Preview-Key', previewKey)
        .send(result.buffer);
    } catch (error) {
      const message = (error as Error).message || '模板预览生成失败';
      req.log.warn({ err: error, userId: user.id }, 'templates/render-preview docxBuilder fallback failed');
      return reply.code(400).send({ error: message });
    }
  });

  app.get('/templates', async (req) => {
    return store.listTemplates(userOf(req));
  });

  app.get('/templates/:id', async (req) => {
    const { id } = req.params as { id: string };
    return store.getTemplate(userOf(req), id);
  });

  app.post('/templates/:id/duplicate', async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      return await store.duplicateTemplate(userOf(req), id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '复制模板失败';
      const code = msg.includes('不存在') ? 404 : 400;
      return reply.code(code).send({ error: msg });
    }
  });

  app.post('/templates', async (req) => {
    const body = (req as FastifyRequest & { body: any }).body ?? {};
    // is_shared 从 body 剥出，不混进模板 config blob。
    const { is_shared, ...config } = body;
    return store.createTemplate(userOf(req), config, typeof is_shared === 'boolean' ? is_shared : undefined);
  });

  app.put('/templates/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req as FastifyRequest & { body: any }).body ?? {};
    const { is_shared, ...config } = body;
    return store.updateTemplate(userOf(req), id, config);
  });

  app.delete('/templates/:id', async (req) => {
    const { id } = req.params as { id: string };
    return store.deleteTemplate(userOf(req), id);
  });

  app.patch('/templates/:id/share', async (req, reply) => {
    const user = userOf(req);
    if (user.role !== 'admin') {
      return reply.code(403).send({ error: '仅管理员可调整共享状态' });
    }
    const { id } = req.params as { id: string };
    const { isShared } = (req as FastifyRequest & { body: any }).body ?? {};
    if (typeof isShared !== 'boolean') {
      return reply.code(400).send({ error: '缺少 isShared 参数' });
    }
    try {
      return await store.setShared(user, id, isShared);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '调整共享失败';
      const code = msg.includes('不存在') ? 404 : 400;
      return reply.code(code).send({ error: msg });
    }
  });
}
