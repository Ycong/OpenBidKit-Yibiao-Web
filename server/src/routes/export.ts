// 导出 Word 路由（受保护、项目作用域——requireProject preHandler 挂 req.projectId）。
// POST /api/export/word → 服务端渲染 docx 并以 attachment 流回浏览器。
// POST /api/export/preview → 服务端渲染 docx 并直接返回字节，供前端 Word 实时预览（不触发下载）。
// 进度经 EventBus 的 export-progress 通道推 SSE（按 projectId 路由，requestId 过滤）。
import type { FastifyInstance, FastifyPluginOptions, FastifyRequest, FastifyReply } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { getProjectId } from '../auth/middleware';
import { exportWordToBuffer } from '../export/service';
import { exportWordWithOpenXml, shouldUseOpenXmlExport } from '../export/openxmlExport';
import type { ExportWordPayload } from '../export/format';
import { eventBus } from '../events/bus';
import { normalizeSubjectReplacements } from '../tasks/utils/subjectReplacement';
import { createWorkspacePaths } from '../document/paths';
import { getOpenXmlHelperService } from '../openxml/service';
import { createTechnicalPlanStore } from '../technical-plan/store';
import { captureExportFailure } from '../technical-plan/exportFailure';
import {
  BID_TEMPLATE_FILLED_NAME,
  BID_TEMPLATE_SOURCE_NAME,
  bidTemplateRelativePath,
  createBidTemplateService,
} from '../technical-plan/bidTemplate';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// RFC 5987 编码中文文件名：filename="fallback"; filename*=UTF-8''%E6%A0%87...
function buildContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || 'export.docx';
  const encoded = encodeURIComponent(filename).replace(/['()]/g, escape).replace(/\*/g, '%2A');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

// 编号(projectCode)仅服务端从 DB 取（客户端不传）；名称优先用客户端值，兜底 DB。
async function resolveExportPayload(
  prisma: PrismaClient,
  req: FastifyRequest,
  projectId: string,
  body: ExportWordPayload | undefined,
): Promise<ExportWordPayload> {
  let projectCode: string | undefined;
  let projectName: string | undefined = body?.project_name;
  let subjectReplacementCommentTerms: string[] = [];
  let appendixSpecs: Record<string, unknown> = {};
  try {
    const project = await prisma.project.findUnique({
      where: { id: Number(projectId) },
      select: { projectCode: true, name: true, subjectReplacements: true },
    });
    if (project?.projectCode) projectCode = project.projectCode;
    if (!projectName && project?.name) projectName = project.name;
    subjectReplacementCommentTerms = [...new Set(
      normalizeSubjectReplacements(project?.subjectReplacements)
        .map((item) => String(item.fullname || '').trim())
        .filter(Boolean),
    )];
  } catch (err) {
    req.log.warn({ err, projectId }, '读取项目编号/名称失败（不影响导出）');
  }
  try {
    appendixSpecs = await createTechnicalPlanStore(prisma).readAppendixSpecs(Number(projectId));
  } catch (err) {
    req.log.warn({ err, projectId }, '读取工程附表原表规格失败（导出将只使用当前正文表格）');
  }

  return {
    requestId: body?.requestId,
    project_code: projectCode,
    project_name: projectName,
    outline: Array.isArray(body?.outline) ? body.outline : [],
    export_format: body?.export_format ?? null,
    // 服务端默认以项目 workspace 根为 base_dir：相对路径图片与 yibiao-asset:// 配图都按它解析。
    base_dir: body?.base_dir || body?.baseDir || createWorkspacePaths(Number(projectId)).workspaceDir,
    subject_replacement_comment_terms: subjectReplacementCommentTerms,
    feasibility_options: body?.feasibility_options,
    appendix_specs: appendixSpecs,
  };
}

// 导出引擎选择：完整投标文件/商务标独立成册（或已抽取商务模板）且 OpenXmlHelper 可用时走整本导出，
// 否则沿用 docx 库导出（技术方案 aligned 模式行为不变）；body.export_engine 可显式指定 openxml / legacy。
async function resolveExportEngine(
  prisma: PrismaClient,
  projectId: string,
  body: (ExportWordPayload & { export_engine?: string }) | undefined,
): Promise<'openxml' | 'legacy'> {
  const requested = String(body?.export_engine || '').trim();
  if (requested === 'legacy') return 'legacy';
  // 可研报告的封面/编制说明/附表是 docx 库导出链路的专属内容；未显式指定时固定走 legacy。
  if (body?.feasibility_options && requested !== 'openxml') return 'legacy';
  const service = getOpenXmlHelperService();
  const available = service.isAvailable();
  if (requested === 'openxml') {
    if (!available) throw new Error(`Open XML 助手尚未安装：${service.executablePath}`);
    return 'openxml';
  }
  let outlineMode = 'aligned';
  try {
    const plan = await createTechnicalPlanStore(prisma).loadTechnicalPlan(Number(projectId));
    outlineMode = String((plan as { outlineMode?: string }).outlineMode || 'aligned');
  } catch (err) {
    // 读不到技术方案状态时按 aligned 处理，保持原有导出链路。
  }
  return shouldUseOpenXmlExport(Number(projectId), outlineMode, available) ? 'openxml' : 'legacy';
}

// onProgress → SSE export-progress 通道（按 requestId 过滤，UI 只关心自己发起的那次）。
function createProgressEmitter(projectId: string, requestId: string | undefined) {
  return (event: { phase?: string; progress?: number; message?: string; warnings?: string[] }) => {
    eventBus.emit(projectId, 'export-progress', {
      requestId,
      phase: event.phase || 'running',
      progress: typeof event.progress === 'number' ? event.progress : 0,
      message: event.message || '',
      warnings: event.warnings || [],
    });
  };
}

export async function exportRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;
  app.post('/export/word', { bodyLimit: 50 * 1024 * 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req as FastifyRequest & { body: unknown }).body as ExportWordPayload | undefined;
    const projectId = String(getProjectId(req));
    const requestId = body?.requestId;

    const payload = await resolveExportPayload(prisma, req, projectId, body);
    const onProgress = createProgressEmitter(projectId, requestId);

    let result;
    try {
      const engine = await resolveExportEngine(prisma, projectId, body as (ExportWordPayload & { export_engine?: string }) | undefined);
      result = engine === 'openxml'
        ? await exportWordWithOpenXml({ ...payload, projectId: Number(projectId) }, { prisma, projectId: Number(projectId), onProgress })
        : await exportWordToBuffer(payload, { onProgress });
    } catch (error) {
      const message = (error as Error).message || '导出失败';
      req.log.error({ err: error, projectId }, 'export/word failed');
      // 固化失败现场，供「AI 修复导出失败」入口按原导出配置诊断修复（失败不覆盖原错误）。
      const failureId = captureExportFailure(Number(projectId), {
        project_name: payload.project_name,
        export_format: payload.export_format,
        workspaceDir: payload.base_dir || payload.baseDir,
      }, error, { phase: String((error as { phase?: string })?.phase || 'convert') });
      eventBus.emit(projectId, 'export-progress', { requestId, phase: 'error', progress: 100, message, warnings: [] });
      return reply.code(400).send({ error: message, ...(failureId ? { failureId } : {}) });
    }

    // 记录最近一次成功导出时间（best-effort，失败不阻断下载）。仪表盘进度据此判定：正文完成 + 导出过 → 100%。
    try {
      await prisma.project.update({ where: { id: Number(projectId) }, data: { lastExportedAt: new Date() } });
    } catch (err) {
      req.log.warn({ err, projectId }, '记录导出时间失败（不影响下载）');
    }

    return reply
      .header('Content-Type', DOCX_MIME)
      .header('Content-Disposition', buildContentDisposition(result.filename))
      .header('Content-Length', String(result.buffer.length))
      .send(result.buffer);
  });

  app.post('/export/preview', { bodyLimit: 50 * 1024 * 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req as FastifyRequest & { body: unknown }).body as ExportWordPayload | undefined;
    const projectId = String(getProjectId(req));
    const payload = await resolveExportPayload(prisma, req, projectId, body);
    if (!payload.outline?.length) {
      return reply.code(400).send({ error: '没有可预览的正文。' });
    }

    const onProgress = createProgressEmitter(projectId, payload.requestId);
    try {
      const engine = await resolveExportEngine(prisma, projectId, body as (ExportWordPayload & { export_engine?: string }) | undefined);
      const result = engine === 'openxml'
        ? await exportWordWithOpenXml({ ...payload, projectId: Number(projectId) }, { prisma, projectId: Number(projectId), onProgress })
        : await exportWordToBuffer(payload, { onProgress });
      return reply
        .header('Content-Type', DOCX_MIME)
        .header('Content-Length', String(result.buffer.length))
        .header('Cache-Control', 'no-store')
        .send(result.buffer);
    } catch (error) {
      const message = (error as Error).message || '预览生成失败';
      req.log.error({ err: error, projectId }, 'export/preview failed');
      eventBus.emit(projectId, 'export-progress', { requestId: payload.requestId, phase: 'error', progress: 100, message, warnings: [] });
      return reply.code(400).send({ error: message });
    }
  });

  // 正文页商务章节 Word 预览：已回填时取 template-filled.docx，未回填时取 template-source.docx，
  // 按章节块范围切出单章 docx；规则表章节在规则表未生成/未编制时返回 404。
  app.post('/export/preview-business-chapter', async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req as FastifyRequest & { body: unknown }).body as { nodeId?: unknown } | undefined;
    const nodeId = typeof body?.nodeId === 'string' ? body.nodeId.trim() : '';
    if (!nodeId) {
      return reply.code(400).send({ error: '缺少要预览的章节 nodeId' });
    }
    const projectId = Number(getProjectId(req));
    try {
      const bidTemplate = createBidTemplateService({ prisma });
      const state = await bidTemplate.readBidTemplateState(projectId);
      const metaChapters = state.meta?.chapters || [];
      const fieldChapters = state.fields?.chapters || [];
      const chapters = state.hasFilled && fieldChapters.length ? fieldChapters : metaChapters;
      const chapter = chapters.find((item) => String(item.id || '') === nodeId);
      if (!chapter) {
        return reply.code(404).send({ error: '未在商务模板中找到该章节' });
      }
      if (state.hasFilled) {
        if (chapter.rule_page && !state.ruleTables.length) {
          return reply.code(404).send({ error: '该规则表章节尚未完成规则表编制，暂无可预览内容' });
        }
      } else if (chapter.rule_page) {
        return reply.code(404).send({ error: '该规则表章节尚未生成，暂无可预览内容' });
      }
      const helper = getOpenXmlHelperService();
      if (!helper.isAvailable()) {
        return reply.code(503).send({ error: 'OpenXmlHelper 不可用，无法生成商务章节 Word 预览' });
      }
      const input = state.hasFilled
        ? bidTemplateRelativePath(BID_TEMPLATE_FILLED_NAME)
        : bidTemplateRelativePath(BID_TEMPLATE_SOURCE_NAME);
      const buffer = await helper.createTemplateChapterDocx(
        createWorkspacePaths(projectId).workspaceDir,
        {
          input,
          startBlock: Number(chapter.start_block || 0),
          endBlock: Number(chapter.end_block || 0),
        },
      );
      const safeName = nodeId.replace(/[^A-Za-z0-9._-]+/g, '_');
      return reply
        .header('Content-Type', DOCX_MIME)
        .header('Content-Disposition', `inline; filename="business-chapter-${safeName}.docx"`)
        .header('Content-Length', String(buffer.length))
        .header('Cache-Control', 'no-store')
        .header('X-Preview-Engine', 'openxml')
        .send(buffer);
    } catch (error) {
      const message = (error as Error).message || '商务章节预览生成失败';
      req.log.warn({ err: error, projectId, nodeId }, 'export/preview-business-chapter failed');
      return reply.code(400).send({ error: message });
    }
  });
}
