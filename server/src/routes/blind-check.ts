// 暗标合规检查命名空间路由（受保护，按项目隔离，叠加 bid-check 模块门禁）。
// 程序检查与程序修复走 OpenXmlHelper 的 blind-check-inspect / blind-check-fix；
// AI 复核与 AI 修复走 Agent（blind-check-dump 导出正文），AI 预设提取走项目 AI JSON 请求。
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { AgentService } from '../agent/types';
import { getProjectId } from '../auth/middleware';
import { collectParsedImports, collectRawUploads } from '../document/multipart';
import { buildMerged } from '../config/store';
import { getAiService } from '../ai/service';
import {
  clearBlindCheck,
  createPreset,
  deletePreset,
  importFile,
  listPresets,
  loadState,
  readTechnicalPlanTender,
  removeFile,
  saveUiState,
  selectPreset,
  updatePreset,
} from '../blind-check/store';
import { readFixedDocument, runBlindCheckAiReview, runBlindCheckFix, runBlindCheckInspection } from '../blind-check/service';
import { runBlindCheckPresetExtraction } from '../blind-check/presetExtractionService';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function bad(reply: FastifyReply, error: unknown, fallback: string, code = 400): FastifyReply {
  return reply.code(code).send({ error: errorMessage(error, fallback) });
}

export async function blindCheckRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma?: PrismaClient }).prisma;
  const agentService = (app as unknown as { agentService?: AgentService }).agentService;
  const bodyOf = (req: FastifyRequest): Record<string, unknown> => {
    const body = (req as FastifyRequest & { body: unknown }).body;
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  };
  const projectAiRequestJson = async (projectId: number): Promise<(request: Record<string, unknown>) => Promise<unknown>> => {
    if (!prisma) throw new Error('AI 配置不可用，无法提取格式要求');
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
    if (!project) throw new Error('项目不存在');
    const config = await buildMerged(prisma, project.ownerId);
    const ai = getAiService();
    return (request) => ai.requestJson({ ...config, __sseProjectId: projectId }, request);
  };

  app.get('/blind-check/state', async (req) => loadState(getProjectId(req)));

  app.get('/blind-check/presets', async (req) => listPresets(getProjectId(req)));

  app.post('/blind-check/import-file', async (req, reply) => {
    const { files, errors } = await collectRawUploads(req);
    const file = files[0];
    if (!file) return bad(reply, errors[0] || '未选择文件', '未选择文件', 422);
    try {
      return await importFile(getProjectId(req), file.fileName, file.buffer);
    } catch (error) {
      return bad(reply, error, '上传待检文档失败', 422);
    }
  });

  app.post('/blind-check/remove-file', async (req) => removeFile(getProjectId(req)));

  app.post('/blind-check/clear', async (req) => clearBlindCheck(getProjectId(req)));

  app.post('/blind-check/ui-state', async (req) => saveUiState(getProjectId(req), bodyOf(req)));

  app.post('/blind-check/select-preset', async (req, reply) => {
    const body = bodyOf(req);
    try {
      return await selectPreset(getProjectId(req), String(body.presetId || ''));
    } catch (error) {
      return bad(reply, error, '选择预设失败');
    }
  });

  app.post('/blind-check/presets', async (req, reply) => {
    const body = bodyOf(req);
    try {
      const { preset, state } = await createPreset(getProjectId(req), {
        name: body.name !== undefined ? String(body.name) : undefined,
        basePresetId: body.basePresetId !== undefined ? String(body.basePresetId) : undefined,
      });
      return { preset, state };
    } catch (error) {
      return bad(reply, error, '创建预设失败');
    }
  });

  app.post('/blind-check/presets/:id', async (req, reply) => {
    const params = req.params as { id?: string };
    const body = bodyOf(req);
    try {
      const state = await updatePreset(getProjectId(req), String(params.id || ''), {
        ...(body.name !== undefined ? { name: String(body.name) } : {}),
        ...(body.description !== undefined ? { description: String(body.description) } : {}),
        ...(body.profile !== undefined ? { profile: body.profile } : {}),
      });
      return state;
    } catch (error) {
      return bad(reply, error, '保存预设失败');
    }
  });

  app.delete('/blind-check/presets/:id', async (req, reply) => {
    const params = req.params as { id?: string };
    try {
      return await deletePreset(getProjectId(req), String(params.id || ''));
    } catch (error) {
      return bad(reply, error, '删除预设失败');
    }
  });

  app.post('/blind-check/run-check', async (req, reply) => {
    try {
      return await runBlindCheckInspection(getProjectId(req));
    } catch (error) {
      return bad(reply, error, '暗标合规检查失败');
    }
  });

  app.get('/blind-check/tender-sources', async (req) => {
    const tender = await readTechnicalPlanTender(getProjectId(req));
    return { technicalPlan: { available: tender.available, fileName: tender.fileName } };
  });

  app.post('/blind-check/extract-preset', async (req, reply) => {
    const projectId = getProjectId(req);
    try {
      const requestJson = await projectAiRequestJson(projectId);
      return await runBlindCheckPresetExtraction(projectId, { source: 'technical-plan', requestJson });
    } catch (error) {
      return bad(reply, error, '从招标文件提取格式要求失败');
    }
  });

  app.post('/blind-check/extract-preset-file', async (req, reply) => {
    const projectId = getProjectId(req);
    try {
      const { docs, errors, officeMissing } = await collectParsedImports(req);
      const doc = docs[0];
      if (!doc) {
        return bad(reply, errors[0] || '未上传招标文件', '未上传招标文件', officeMissing ? 415 : 422);
      }
      const requestJson = await projectAiRequestJson(projectId);
      return await runBlindCheckPresetExtraction(projectId, {
        source: 'file',
        fileName: doc.fileName,
        content: doc.markdown,
        requestJson,
      });
    } catch (error) {
      return bad(reply, error, '从招标文件提取格式要求失败');
    }
  });

  app.post('/blind-check/run-review', async (req, reply) => {
    const projectId = getProjectId(req);
    try {
      const project = prisma ? await prisma.project.findUnique({ where: { id: projectId }, select: { name: true } }) : null;
      return await runBlindCheckAiReview(projectId, {
        projectName: project?.name,
        deps: { agentService },
      });
    } catch (error) {
      return bad(reply, error, '暗标 AI 复核失败');
    }
  });

  app.post('/blind-check/run-fix', async (req, reply) => {
    const body = bodyOf(req);
    try {
      return await runBlindCheckFix(getProjectId(req), {
        fixRules: body.fixRules,
        ai: typeof body.ai === 'boolean' ? body.ai : undefined,
        deps: { agentService },
      });
    } catch (error) {
      return bad(reply, error, '暗标自动修复失败');
    }
  });

  app.get('/blind-check/fixed-document', async (req, reply) => {
    try {
      const { buffer, fileName } = await readFixedDocument(getProjectId(req));
      return reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)
        .header('Content-Length', String(buffer.length))
        .header('Cache-Control', 'no-store')
        .send(buffer);
    } catch (error) {
      return bad(reply, error, '下载修复副本失败', 404);
    }
  });
}
