// 资信库路由（受保护 + 模块门禁 knowledge-base，公司共享）。
// 桌面能力映射：企业档案/分类图片/证书/员工/业绩/其他资料 + 测试数据导入；
// 员工与人员证书继续走既有 /personnel 路由（本文件只补充人员档案字段与员工分类图片）。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { buildMerged } from '../config/store';
import { collectAssetParts, asString, type UploadedFile } from '../asset-library/multipart';
import { buildCredentialFacts, formatCredentialFactsMarkdown, selectCredentialFactSections } from '../credential-library/facts';
import {
  addAssetRecordImages,
  addCredentialImages,
  deleteAssetRecordImage,
  deleteCertificateRecord,
  deleteCredentialImage,
  deleteOtherMaterialRecord,
  deleteProjectRecord,
  importCredentialLibrary,
  loadCredentialSnapshot,
  readAssetImageFile,
  readCredentialImageFile,
  saveCertificateRecord,
  saveCredentialProfile,
  saveOtherMaterialRecord,
  saveProjectRecord,
  updateAssetRecordImage,
  updateCredentialImage,
} from '../credential-library/store';

type Req = FastifyRequest & { params: Record<string, string>; query: Record<string, string | undefined> };

function bodyOf(req: FastifyRequest): Record<string, unknown> {
  const body = (req as FastifyRequest & { body: unknown }).body;
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function parseCustomNames(raw: string | string[] | undefined): string[] {
  if (raw === undefined) return [];
  if (Array.isArray(raw)) return raw;
  const value = raw.trim();
  if (!value) return [];
  if (value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item ?? ''));
    } catch {
      // 非 JSON 时按换行分隔
    }
  }
  return value.split('\n');
}

function bad(reply: FastifyReply, error: unknown, fallback: string, code = 400): FastifyReply {
  const message = error instanceof Error ? error.message : fallback;
  return reply.code(code).send({ success: false, error: message, message });
}

function parseAssetLibrary(raw: string): 'company' | 'project' | 'other' | null {
  return raw === 'company' || raw === 'project' || raw === 'other' ? raw : null;
}

async function streamImage(reply: FastifyReply, file: { absPath: string; mimeType: string; originalName: string } | null) {
  if (!file) return reply.code(404).send({ success: false, error: '图片不存在', message: '图片不存在' });
  try {
    await fsp.access(file.absPath);
  } catch {
    return reply.code(404).send({ success: false, error: '图片文件不存在', message: '图片文件不存在' });
  }
  reply.header('Content-Type', file.mimeType || 'application/octet-stream');
  return reply.send(fs.createReadStream(file.absPath));
}

export async function credentialLibraryRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;

  // GET /credential-library → 完整快照（桌面 load() 形状）
  app.get('/credential-library', async () => loadCredentialSnapshot(prisma));

  // GET /credential-library/facts?sections=基本信息,资质 → 全局事实可引用的白名单事实与插入文本
  app.get('/credential-library/facts', async (req) => {
    const query = (req as Req).query;
    const sections = query.sections === undefined
      ? undefined
      : query.sections.split(',').map((item) => item.trim()).filter(Boolean);
    const all = buildCredentialFacts(await loadCredentialSnapshot(prisma));
    const facts = selectCredentialFactSections(all, sections);
    return {
      facts,
      allSections: Object.keys(all),
      markdown: formatCredentialFactsMarkdown(facts),
    };
  });

  // PUT /credential-library/profile（JSON 局部字段）→ { snapshot }
  app.put('/credential-library/profile', async (req, reply) => {
    try {
      return { snapshot: await saveCredentialProfile(prisma, bodyOf(req)) };
    } catch (error) {
      return bad(reply, error, '保存企业档案失败');
    }
  });

  // POST /credential-library/profile/images（multipart：fieldKey + files + customNames）→ { snapshot }
  app.post('/credential-library/profile/images', async (req, reply) => {
    try {
      const { fields, files } = await collectAssetParts(req);
      const fieldKey = asString(fields.fieldKey).trim();
      if (!fieldKey) return bad(reply, null, '缺少图片栏目');
      return {
        snapshot: await addCredentialImages(prisma, 'profile', '1', fieldKey, files, parseCustomNames(fields.customNames)),
      };
    } catch (error) {
      return bad(reply, error, '上传企业图片失败');
    }
  });

  // POST /credential-library/employees/:id/images（multipart）→ { snapshot }
  app.post('/credential-library/employees/:id/images', async (req, reply) => {
    try {
      const { id } = (req as Req).params;
      const { fields, files } = await collectAssetParts(req);
      const fieldKey = asString(fields.fieldKey).trim();
      if (!fieldKey) return bad(reply, null, '缺少图片栏目');
      return {
        snapshot: await addCredentialImages(prisma, 'employee', id, fieldKey, files, parseCustomNames(fields.customNames)),
      };
    } catch (error) {
      return bad(reply, error, '上传人员图片失败');
    }
  });

  // GET /credential-library/images/:imageId/file → 档案/员工图片字节（Bearer 鉴权）
  app.get('/credential-library/images/:imageId/file', async (req, reply) => {
    const { imageId } = (req as Req).params;
    return streamImage(reply, await readCredentialImageFile(prisma, imageId));
  });

  // PATCH /credential-library/images/:imageId（JSON：customName/sortOrder）→ { snapshot }
  app.patch('/credential-library/images/:imageId', async (req, reply) => {
    try {
      const { imageId } = (req as Req).params;
      const body = bodyOf(req);
      return {
        snapshot: await updateCredentialImage(prisma, imageId, {
          customName: body.customName !== undefined ? asString(body.customName as string) : undefined,
          sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
        }),
      };
    } catch (error) {
      return bad(reply, error, '更新图片失败');
    }
  });

  // DELETE /credential-library/images/:imageId → { snapshot }
  app.delete('/credential-library/images/:imageId', async (req, reply) => {
    try {
      const { imageId } = (req as Req).params;
      return { snapshot: await deleteCredentialImage(prisma, imageId) };
    } catch (error) {
      return bad(reply, error, '删除图片失败');
    }
  });

  // 证书（公司资质库同一数据源）
  app.post('/credential-library/certificates', async (req, reply) => {
    try {
      return { snapshot: await saveCertificateRecord(prisma, bodyOf(req)) };
    } catch (error) {
      return bad(reply, error, '保存证书失败');
    }
  });
  app.patch('/credential-library/certificates/:id', async (req, reply) => {
    try {
      const { id } = (req as Req).params;
      return { snapshot: await saveCertificateRecord(prisma, { ...bodyOf(req), certificateId: id }) };
    } catch (error) {
      return bad(reply, error, '保存证书失败');
    }
  });
  app.delete('/credential-library/certificates/:id', async (req, reply) => {
    try {
      const { id } = (req as Req).params;
      return { snapshot: await deleteCertificateRecord(prisma, id) };
    } catch (error) {
      return bad(reply, error, '删除证书失败');
    }
  });

  // 业绩
  app.post('/credential-library/projects', async (req, reply) => {
    try {
      return { snapshot: await saveProjectRecord(prisma, bodyOf(req)) };
    } catch (error) {
      return bad(reply, error, '保存业绩失败');
    }
  });
  app.patch('/credential-library/projects/:id', async (req, reply) => {
    try {
      const { id } = (req as Req).params;
      return { snapshot: await saveProjectRecord(prisma, { ...bodyOf(req), projectId: id }) };
    } catch (error) {
      return bad(reply, error, '保存业绩失败');
    }
  });
  app.delete('/credential-library/projects/:id', async (req, reply) => {
    try {
      const { id } = (req as Req).params;
      return { snapshot: await deleteProjectRecord(prisma, id) };
    } catch (error) {
      return bad(reply, error, '删除业绩失败');
    }
  });

  // 其他资料
  app.post('/credential-library/other-materials', async (req, reply) => {
    try {
      return { snapshot: await saveOtherMaterialRecord(prisma, bodyOf(req)) };
    } catch (error) {
      return bad(reply, error, '保存其他资料失败');
    }
  });
  app.patch('/credential-library/other-materials/:id', async (req, reply) => {
    try {
      const { id } = (req as Req).params;
      return { snapshot: await saveOtherMaterialRecord(prisma, { ...bodyOf(req), materialId: id }) };
    } catch (error) {
      return bad(reply, error, '保存其他资料失败');
    }
  });
  app.delete('/credential-library/other-materials/:id', async (req, reply) => {
    try {
      const { id } = (req as Req).params;
      return { snapshot: await deleteOtherMaterialRecord(prisma, id) };
    } catch (error) {
      return bad(reply, error, '删除其他资料失败');
    }
  });

  // 证书/业绩/其他资料（AssetItem）图片
  app.post('/credential-library/assets/:library/:id/images', async (req, reply) => {
    try {
      const { library: rawLibrary, id } = (req as Req).params;
      const library = parseAssetLibrary(rawLibrary);
      if (!library) return bad(reply, null, '无效的资料库类型');
      const { fields, files } = await collectAssetParts(req);
      const fieldKey = asString(fields.fieldKey).trim();
      if (!fieldKey) return bad(reply, null, '缺少图片栏目');
      return {
        snapshot: await addAssetRecordImages(prisma, library, id, fieldKey, files, parseCustomNames(fields.customNames)),
      };
    } catch (error) {
      return bad(reply, error, '上传资料图片失败');
    }
  });
  app.patch('/credential-library/assets/:library/:id/images/:fileId', async (req, reply) => {
    try {
      const { library: rawLibrary, id, fileId } = (req as Req).params;
      const library = parseAssetLibrary(rawLibrary);
      if (!library) return bad(reply, null, '无效的资料库类型');
      const body = bodyOf(req);
      return {
        snapshot: await updateAssetRecordImage(prisma, library, id, fileId, {
          customName: body.customName !== undefined ? asString(body.customName as string) : undefined,
          sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
        }),
      };
    } catch (error) {
      return bad(reply, error, '更新图片失败');
    }
  });
  app.delete('/credential-library/assets/:library/:id/images/:fileId', async (req, reply) => {
    try {
      const { library: rawLibrary, id, fileId } = (req as Req).params;
      const library = parseAssetLibrary(rawLibrary);
      if (!library) return bad(reply, null, '无效的资料库类型');
      return { snapshot: await deleteAssetRecordImage(prisma, library, id, fileId) };
    } catch (error) {
      return bad(reply, error, '删除图片失败');
    }
  });
  app.get('/credential-library/assets/:library/:id/files/:fileId', async (req, reply) => {
    const { library: rawLibrary, id, fileId } = (req as Req).params;
    const library = parseAssetLibrary(rawLibrary);
    if (!library) return bad(reply, null, '无效的资料库类型');
    return streamImage(reply, await readAssetImageFile(prisma, library, id, fileId));
  });

  // POST /credential-library/import（multipart：config JSON 或 credential-library.json 文件 + 图片）→ 完整替换
  app.post('/credential-library/import', async (req, reply) => {
    try {
      const user = (req as FastifyRequest & { user?: { id: number } }).user;
      if (!user) return bad(reply, null, '未登录', 401);
      const config = await buildMerged(prisma, user.id);
      if (!config?.developer_mode) {
        return bad(reply, new Error('请先开启开发者模式'), '请先开启开发者模式', 403);
      }
      const { fields, files } = await collectAssetParts(req);
      let rawConfig: unknown;
      const configField = asString(fields.config).trim();
      let imageUploads: UploadedFile[] = files;
      if (configField) {
        rawConfig = JSON.parse(configField.replace(/^\uFEFF/, ''));
      } else {
        const jsonIndex = files.findIndex((file) => file.filename.toLowerCase().endsWith('.json'));
        if (jsonIndex < 0) return bad(reply, new Error('缺少 credential-library.json'), '缺少 credential-library.json');
        rawConfig = JSON.parse(files[jsonIndex].buffer.toString('utf8').replace(/^\uFEFF/, ''));
        imageUploads = files.filter((_, index) => index !== jsonIndex);
      }
      return await importCredentialLibrary(prisma, rawConfig, imageUploads);
    } catch (error) {
      return bad(reply, error, '导入资信库失败');
    }
  });
}
