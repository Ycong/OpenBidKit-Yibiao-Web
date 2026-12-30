// 技术方案状态命名空间路由（受保护，按 projectId 隔离）。
// RPC 风格 POST：每条写路由返回完整 TechnicalPlanState（select-bid-section/clear 多一层 envelope）。
// 移植自 client/electron/ipc/technicalPlanIpc.cjs 的 1:1 透传契约。
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import type { PrismaClient } from '@prisma/client';
import { getProjectId } from '../auth/middleware';
import { getAiService } from '../ai/service';
import { buildMerged } from '../config/store';
import { createTechnicalPlanStore } from '../technical-plan/store';
import { createBidTemplateService } from '../technical-plan/bidTemplate';
import {
  calculateOriginalPlanRestoration,
  collectOutlineLeafIds,
  type OriginalPlanRestorationPlanLike,
} from '../technical-plan/originalPlanRestoration';
import { splitOriginalPlanSegments } from '../tasks/utils/contentGenerationHelpers';
import {
  collectBusinessTableLeaves,
  generateBusinessTableContent,
  type BusinessTableContext,
} from '../technical-plan/businessTables';
import { collectParsedImports } from '../document/multipart';
import { collectAssetParts } from '../asset-library/multipart';
import { calculateBoq, calculatePriceSchedule, normalizeUploadedTotal } from '../technical-plan/boqCalculator';
import { calculateAppendixTable } from '../technical-plan/appendixTableCalculator';
import {
  readExportFailure,
  readLatestExportFailure,
} from '../technical-plan/exportFailure';

export async function technicalPlanRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;
  const store = createTechnicalPlanStore(prisma);

  const bodyOf = (req: FastifyRequest) => (req as FastifyRequest & { body: unknown }).body as Record<string, unknown> | undefined;
  const calculationError = (reply: FastifyReply, error: unknown, fallback: string) => {
    const detail = error as { message?: string; code?: string; details?: unknown };
    return reply.code(400).send({
      error: detail?.message || fallback,
      ...(detail?.code ? { code: detail.code } : {}),
      ...(detail?.details ? { details: detail.details } : {}),
    });
  };

  app.get('/technical-plan/state', async (req) => store.loadTechnicalPlan(getProjectId(req)));

  // 投标计算器（与桌面 contentTools 的纯计算逻辑等价；不写工作区，不产生动态事实）。
  app.post('/technical-plan/calculator/boq', async (req, reply) => {
    try {
      return calculateBoq(bodyOf(req));
    } catch (error) {
      return calculationError(reply, error, '工程量清单计价失败');
    }
  });
  app.post('/technical-plan/calculator/price-schedule', async (req, reply) => {
    try {
      return calculatePriceSchedule(bodyOf(req));
    } catch (error) {
      return calculationError(reply, error, '分项报价计算失败');
    }
  });
  app.post('/technical-plan/calculator/total', async (req, reply) => {
    try {
      return normalizeUploadedTotal(bodyOf(req));
    } catch (error) {
      return calculationError(reply, error, '投标总价换算失败');
    }
  });
  app.post('/technical-plan/calculator/appendix', async (req, reply) => {
    try {
      return calculateAppendixTable(bodyOf(req));
    } catch (error) {
      return calculationError(reply, error, '工程附表核算失败');
    }
  });

  app.post('/technical-plan/step', async (req) => store.updateStep(getProjectId(req), bodyOf(req)?.step));

  app.post('/technical-plan/workflow-kind', async (req) => store.setWorkflowKind(getProjectId(req), bodyOf(req)?.workflowKind));

  app.post('/technical-plan/switch-workflow-kind', async (req) => store.switchWorkflowKind(getProjectId(req), bodyOf(req)?.workflowKind));

  app.post('/technical-plan/bid-analysis-config', async (req) =>
    store.saveBidAnalysisConfig(
      getProjectId(req),
      bodyOf(req) as { mode?: unknown; selectedTaskIds?: unknown; bidSectionMode?: unknown; bidSectionAutoEnabled?: unknown },
    ),
  );

  app.post('/technical-plan/outline-config', async (req) =>
    store.saveOutlineConfig(
      getProjectId(req),
      bodyOf(req) as { referenceKnowledgeDocumentIds?: unknown; outlineExpansionMode?: unknown; outlineMode?: unknown; mirrorProcurementEnabled?: unknown; outlineWordControlOptions?: unknown },
    ),
  );

  app.post('/technical-plan/outline', async (req) =>
    store.saveOutline(
      getProjectId(req),
      bodyOf(req) as { outlineData?: unknown; reason?: string; idMap?: Record<string, string>; affectedNodeIds?: string[] },
    ),
  );

  app.post('/technical-plan/global-facts', async (req) => store.saveGlobalFacts(getProjectId(req), bodyOf(req)?.globalFacts));

  app.post('/technical-plan/content-generation-options', async (req) =>
    store.saveContentGenerationOptions(getProjectId(req), bodyOf(req)?.options),
  );

  app.post('/technical-plan/chapter-content', async (req) =>
    store.saveChapterContent(getProjectId(req), bodyOf(req) as { nodeId?: string; content?: unknown }),
  );

  app.post('/technical-plan/select-bid-section', async (req) => {
    const projectId = getProjectId(req);
    const result = await store.selectBidSection(projectId, bodyOf(req)?.selectedSection as { id?: string; title?: string });
    // 后台解析若因多标段未选范围而暂存，选段成功后自动续接（对齐桌面 taskService.selectBidSection）。
    const taskService = (app as unknown as { taskService?: { resumePendingBidAnalysis?: (projectId: number) => Promise<void> } }).taskService;
    if (result?.success && taskService?.resumePendingBidAnalysis) {
      try {
        await taskService.resumePendingBidAnalysis(projectId);
      } catch (error) {
        req.log.warn({ err: error, projectId }, 'resume pending bid analysis failed');
      }
    }
    return result;
  });

  app.post('/technical-plan/clear', async (req) => store.clear(getProjectId(req)));

  // 正文 AI 调整：启用确认 / 关闭（恢复手动模式）/ 导出失败现场查询。
  app.post('/technical-plan/document-adjustment/enable', async (req) =>
    store.enableDocumentAdjustment(Number(getProjectId(req))),
  );
  app.post('/technical-plan/document-adjustment/disable', async (req) =>
    store.disableDocumentAdjustment(Number(getProjectId(req))),
  );
  app.get('/technical-plan/export-failure/latest', async (req) => {
    const failure = readLatestExportFailure(Number(getProjectId(req)));
    return failure ? { ok: true, failure } : { ok: false, failure: null };
  });
  app.get('/technical-plan/export-failure/:id', async (req, reply) => {
    const id = (req.params as { id?: string })?.id;
    const failure = readExportFailure(Number(getProjectId(req)), id);
    if (!failure) return reply.code(404).send({ error: '未找到导出失败现场' });
    return { ok: true, failure };
  });

  // 商务模板：从招标原件 Word 抽章 → 扫描字段；字段回填写入 template-filled.docx；整本导出时自动并入。
  app.get('/technical-plan/bid-template', async (req) => {
    const projectId = Number(getProjectId(req));
    const bidTemplate = createBidTemplateService({ prisma });
    const state = await bidTemplate.readBidTemplateState(projectId);
    return { ok: true, ...state };
  });

  app.post('/technical-plan/bid-template/extract', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const bidTemplate = createBidTemplateService({ prisma });
    const body = bodyOf(req) || {};
    const rawSelections = body.sourceSelections ?? body.source_selections ?? body.chapter_sources;
    const sourceSelections = rawSelections && typeof rawSelections === 'object' && !Array.isArray(rawSelections)
      ? Object.fromEntries(
        Object.entries(rawSelections as Record<string, unknown>)
          .map(([key, value]) => [String(key || '').trim(), typeof value === 'string' ? value.trim() : ''])
          .filter(([key, value]) => key && value),
      )
      : undefined;
    try {
      // AI 语义分类：用项目所有者配置包装 requestJson；AI 不可用或失败时服务内部自动回退本地确定性分类。
      let requestJson: ((request: Record<string, unknown>) => Promise<unknown>) | undefined;
      try {
        const project = await prisma.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
        if (project) {
          const config = await buildMerged(prisma, project.ownerId);
          const ai = getAiService();
          requestJson = (request) => ai.requestJson({ ...config, __sseProjectId: projectId }, request);
        }
      } catch (error) {
        req.log.warn({ err: error, projectId }, 'bid-template ai config unavailable, fallback to local classification');
      }
      return await bidTemplate.extractBidTemplate(projectId, { requestJson, sourceSelections });
    } catch (error) {
      const message = (error as Error).message || '商务模板抽取失败';
      req.log.warn({ err: error, projectId }, 'bid-template extract failed');
      return reply.code(400).send({ error: message });
    }
  });

  app.post('/technical-plan/bid-template/fields', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const bidTemplate = createBidTemplateService({ prisma });
    try {
      const values = (bodyOf(req)?.values ?? []) as unknown[];
      const ruleTables = (bodyOf(req)?.ruleTables ?? []) as unknown[];
      return await bidTemplate.saveBidTemplateFields(projectId, values, ruleTables);
    } catch (error) {
      const message = (error as Error).message || '商务模板字段回填失败';
      req.log.warn({ err: error, projectId }, 'bid-template fields failed');
      return reply.code(400).send({ error: message });
    }
  });

  // AI 自动编制规则表（清单表逐行/补行 + table 槽位新建表），生成 rule_tables 后回填 template-filled.docx。
  app.post('/technical-plan/bid-template/rule-tables/generate', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const bidTemplate = createBidTemplateService({ prisma });
    try {
      const project = await prisma.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
      if (!project) return reply.code(404).send({ error: '项目不存在。' });
      const config = await buildMerged(prisma, project.ownerId);
      const ai = getAiService();
      const requestJson = (request: Record<string, unknown>) => ai.requestJson({ ...config, __sseProjectId: projectId }, request);
      return await bidTemplate.generateBidTemplateRuleTables(projectId, { requestJson });
    } catch (error) {
      const message = (error as Error).message || '规则表自动编制失败';
      req.log.warn({ err: error, projectId }, 'bid-template rule tables generate failed');
      return reply.code(400).send({ error: message });
    }
  });

  // 读取最终商务模板版式（read-template-layout），供字段对话框按原段落/表格预览。
  app.get('/technical-plan/bid-template/layout', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const bidTemplate = createBidTemplateService({ prisma });
    try {
      return { ok: true, ...(await bidTemplate.readBidTemplateLayout(projectId)) };
    } catch (error) {
      const message = (error as Error).message || '读取商务模板版式失败';
      req.log.warn({ err: error, projectId }, 'bid-template layout failed');
      return reply.code(400).send({ error: message });
    }
  });

  // 商务模板版式校验：字段槽位、章节块范围、规则表行列与页码引用；返回结构化问题并写入 layout-check.json。
  app.post('/technical-plan/bid-template/layout-check', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const bidTemplate = createBidTemplateService({ prisma });
    try {
      const plan = (await store.loadTechnicalPlan(projectId)) as unknown as {
        outlineData?: { outline?: Array<Record<string, unknown>> };
      };
      const outline = plan.outlineData?.outline || [];
      const report = await bidTemplate.checkBidTemplateLayout(projectId, { outline });
      return { ok: true, report };
    } catch (error) {
      const message = (error as Error).message || '商务模板版式校验失败';
      req.log.warn({ err: error, projectId }, 'bid-template layout check failed');
      return reply.code(400).send({ error: message });
    }
  });

  // 商务模板附件：上传图片 / 列出已上传图片 / 带鉴权读取图片 / 资信库选图。
  app.get('/technical-plan/bid-template/attachments', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const bidTemplate = createBidTemplateService({ prisma });
    try {
      return { ok: true, ...(await bidTemplate.listBidTemplateAttachments(projectId)) };
    } catch (error) {
      const message = (error as Error).message || '读取商务模板附件失败';
      req.log.warn({ err: error, projectId }, 'bid-template attachments list failed');
      return reply.code(400).send({ error: message });
    }
  });

  app.post('/technical-plan/bid-template/attachments', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    try {
      const { files } = await collectAssetParts(req);
      if (!files.length) return reply.code(400).send({ error: '请选择要上传的图片文件。' });
      const bidTemplate = createBidTemplateService({ prisma });
      const result = await bidTemplate.saveBidTemplateAttachments(
        projectId,
        files.map((file) => ({ filename: file.filename, buffer: file.buffer })),
      );
      return { ok: true, ...result, attachment: result.attachments[0] };
    } catch (error) {
      const message = (error as Error).message || '上传商务模板附件失败';
      req.log.warn({ err: error, projectId }, 'bid-template attachment upload failed');
      return reply.code(400).send({ error: message });
    }
  });

  app.get('/technical-plan/bid-template/attachments/:name', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const { name } = (req as FastifyRequest & { params: { name: string } }).params;
    try {
      const bidTemplate = createBidTemplateService({ prisma });
      const { absPath, mimeType } = await bidTemplate.resolveBidTemplateAttachment(projectId, name);
      reply.header('Content-Type', mimeType);
      return reply.send(fs.createReadStream(absPath));
    } catch (error) {
      const message = (error as Error).message || '读取商务模板附件失败';
      req.log.warn({ err: error, projectId, name }, 'bid-template attachment read failed');
      return reply.code(404).send({ error: message });
    }
  });

  app.get('/technical-plan/bid-template/asset-images', async (req, reply) => {
    const bidTemplate = createBidTemplateService({ prisma });
    try {
      return { ok: true, ...(await bidTemplate.listBidTemplateAssetImages()) };
    } catch (error) {
      const message = (error as Error).message || '读取资信库图片失败';
      req.log.warn({ err: error }, 'bid-template asset images failed');
      return reply.code(400).send({ error: message });
    }
  });

  app.post('/technical-plan/bid-template/attachments/from-asset', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const bidTemplate = createBidTemplateService({ prisma });
    try {
      return { ok: true, ...(await bidTemplate.importBidTemplateAttachmentFromAsset(projectId, bodyOf(req) || {})) };
    } catch (error) {
      const message = (error as Error).message || '导入资信库图片失败';
      req.log.warn({ err: error, projectId }, 'bid-template attachment import failed');
      return reply.code(400).send({ error: message });
    }
  });

  // 商务模板字段与资信库来源的证据绑定（evidence.json），以及资信库事实大项提示。
  app.get('/technical-plan/bid-template/evidence', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    try {
      const bidTemplate = createBidTemplateService({ prisma });
      return { ok: true, ...(await bidTemplate.listBidTemplateEvidence(projectId)) };
    } catch (error) {
      const message = (error as Error).message || '读取资信库证据绑定失败';
      req.log.warn({ err: error, projectId }, 'bid-template evidence read failed');
      return reply.code(400).send({ error: message });
    }
  });

  // 商务表格自动生成（Web 简化版）：对全部商务表格叶子生成 Markdown 表格正文。
  app.post('/technical-plan/business-tables/generate', async (req, reply) => {
    const projectId = Number(getProjectId(req));
    const body = bodyOf(req) || {};
    const requestedIds = new Set<string>(
      [
        ...(typeof body.itemId === 'string' ? [body.itemId] : []),
        ...(Array.isArray(body.itemIds) ? body.itemIds.map((id) => String(id || '')) : []),
      ].filter(Boolean),
    );
    try {
      const state = await store.loadTechnicalPlan(projectId);
      const outline = (state.outlineData as { outline?: Array<Record<string, unknown>> } | null)?.outline || [];
      const allLeaves = collectBusinessTableLeaves(outline);
      const targets = requestedIds.size ? allLeaves.filter((leaf) => requestedIds.has(leaf.id)) : allLeaves;
      if (!targets.length) {
        return reply.code(400).send({
          error: requestedIds.size
            ? '指定的章节不是可自动生成的商务表格（支持 rule-page / bid-opening-summary / priced-boq / itemized-pricing / energy-eco-list / product-config-list）。'
            : '当前目录没有可自动生成的商务表格章节（支持 rule-page / bid-opening-summary / priced-boq / itemized-pricing / energy-eco-list / product-config-list）。',
        });
      }
      const project = await prisma.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
      if (!project) return reply.code(404).send({ error: '项目不存在。' });
      const config = await buildMerged(prisma, project.ownerId);
      const ai = getAiService();
      const chat = (request: Record<string, unknown>) => ai.chat({ ...config, __sseProjectId: projectId }, request);
      const context: BusinessTableContext = {
        projectOverview: String((state as { projectOverview?: string }).projectOverview || ''),
        techRequirements: String((state as { techRequirements?: string }).techRequirements || ''),
        bidAnalysisTasks: ((state as { bidAnalysisTasks?: BusinessTableContext['bidAnalysisTasks'] }).bidAnalysisTasks) || {},
        globalFacts: ((state as { globalFacts?: BusinessTableContext['globalFacts'] }).globalFacts) || [],
        outline,
        bidSectionMode: String((state as { bidSectionMode?: string }).bidSectionMode || ''),
        selectedSectionTitle: String(((state as { tenderFile?: { selectedSectionTitle?: string } }).tenderFile?.selectedSectionTitle) || ''),
      };
      const generated: Array<{ id: string; title: string; contentMode: string; content: string }> = [];
      const warnings: string[] = [];
      for (const leaf of targets) {
        try {
          const content = await generateBusinessTableContent({ leaf, context }, chat);
          await store.saveChapterContent(projectId, { nodeId: leaf.id, content });
          generated.push({ id: leaf.id, title: leaf.title, contentMode: leaf.contentMode, content });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(`${leaf.title}：${message}`);
          req.log.warn({ err: error, projectId, itemId: leaf.id }, 'business table generate failed');
        }
      }
      if (!generated.length) {
        return reply.code(400).send({ error: warnings.join('；') || '商务表格生成失败。' });
      }
      return { ok: true, generated, warnings, state: await store.loadTechnicalPlan(projectId) };
    } catch (error) {
      const message = (error as Error).message || '商务表格生成失败';
      req.log.warn({ err: error, projectId }, 'business tables generate failed');
      return reply.code(400).send({ error: message });
    }
  });

  // 文件导入（multipart）：bridge 侧 pickFiles → FormData 上传，route 解析后交 store 落盘+写库。
  app.post('/technical-plan/import-tender-document', async (req, reply) => {
    const { docs, errors, officeMissing } = await collectParsedImports(req);
    if (!docs.length) {
      return reply.code(officeMissing ? 415 : 422).send({
        error: errors.join('; ') || '未导入文件',
        code: officeMissing ? 'office_backend_missing' : 'parse_failed',
        officeBackendMissing: officeMissing,
      });
    }
    return store.importTenderDocument(getProjectId(req), docs);
  });

  app.post('/technical-plan/import-original-plan-document', async (req, reply) => {
    const { docs, errors, officeMissing } = await collectParsedImports(req);
    if (!docs.length) {
      return reply.code(officeMissing ? 415 : 422).send({
        error: errors.join('; ') || '未导入文件',
        code: officeMissing ? 'office_backend_missing' : 'parse_failed',
        officeBackendMissing: officeMissing,
      });
    }
    return store.importOriginalPlanDocument(getProjectId(req), docs);
  });

  // P0-1 文件管理补齐：移除单份招标 / 移除原方案 / 已标价工程量清单导入与移除。
  app.delete('/technical-plan/tender-documents/:sourceId', async (req) =>
    store.removeTenderDocument(getProjectId(req), (req.params as { sourceId: string }).sourceId),
  );

  app.delete('/technical-plan/original-plan', async (req) => store.removeOriginalPlanDocument(getProjectId(req)));

  app.post('/technical-plan/priced-boq-document', async (req, reply) => {
    const { docs, errors, officeMissing } = await collectParsedImports(req);
    if (!docs.length) {
      return reply.code(officeMissing ? 415 : 422).send({
        error: errors.join('; ') || '未导入文件',
        code: officeMissing ? 'office_backend_missing' : 'parse_failed',
        officeBackendMissing: officeMissing,
      });
    }
    return store.importPricedBoqDocument(getProjectId(req), docs);
  });

  app.delete('/technical-plan/priced-boq-document', async (req) => store.removePricedBoqDocument(getProjectId(req)));

  app.get('/technical-plan/priced-boq-markdown', async (req) => store.readPricedBoqMarkdown(getProjectId(req)));

  // FS 读（P4-2：从工作区磁盘读回招标/原方案 markdown，可能为空串）
  app.get('/technical-plan/tender-markdown', async (req) => store.readTenderMarkdown(getProjectId(req)));
  app.get('/technical-plan/tender-source-markdown/:sourceId', async (req) =>
    store.readTenderSourceMarkdown(getProjectId(req), (req.params as { sourceId: string }).sourceId),
  );
  app.get('/technical-plan/original-plan-markdown', async (req) => store.readOriginalPlanMarkdown(getProjectId(req)));

  // 原方案还原统计：按当前目录与已落库的还原计划计算，不额外落库，刷新后仍可展示。
  app.get('/technical-plan/original-plan-restoration', async (req, reply) => {
    const projectId = getProjectId(req);
    try {
      const state = (await store.loadTechnicalPlan(projectId)) as unknown as Record<string, unknown>;
      const originalMarkdown = await store.readOriginalPlanMarkdown(projectId);
      const outlineData = state.outlineData as { outline?: Array<{ id?: unknown; children?: unknown }> } | null | undefined;
      const leaves = collectOutlineLeafIds(outlineData?.outline || []);
      const plans = (state.contentGenerationPlans || {}) as Record<string, OriginalPlanRestorationPlanLike>;
      const originalPlanFile = state.originalPlanFile as { contentHash?: string } | null | undefined;
      const stats = calculateOriginalPlanRestoration({
        originalMarkdown,
        sourceHash: String(originalPlanFile?.contentHash || ''),
        segments: splitOriginalPlanSegments(originalMarkdown),
        plans,
        nodeIds: leaves,
      });
      return { ok: true, available: Boolean(originalPlanFile), ...stats };
    } catch (error) {
      const message = (error as Error).message || '读取原方案还原统计失败';
      req.log.warn({ err: error, projectId }, 'original-plan restoration failed');
      return reply.code(400).send({ error: message });
    }
  });

  app.get('/technical-plan/bid-sections', async (req) => store.checkBidSections(getProjectId(req)));
}
