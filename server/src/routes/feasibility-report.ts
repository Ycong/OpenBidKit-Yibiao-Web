// 可行性研究报告命名空间路由（受保护、项目作用域，挂在默认开放模块下）。
// 状态读写与桌面 feasibility-report:* IPC 对齐；任务为后台执行，进度经 SSE 'feasibility-report' 广播。
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { getProjectId } from '../auth/middleware';
import { buildMerged } from '../config/store';
import { getAiService } from '../ai/service';
import { createKnowledgeBaseStore } from '../knowledge-base/store';
import { collectParsedImports } from '../document/multipart';
import {
  clearFeasibilityReport,
  importParsedSources,
  loadFeasibilityState,
  readSourceMarkdown,
  removeSourceDocument,
  saveAnalysis,
  saveChapterContent,
  saveKeyParameters,
  saveOutline,
  saveOutlineConfig,
  saveProjectInfo,
  updateStep,
} from '../feasibility-report/store';
import {
  startAnalysisTask,
  startContentTask,
  startHumanWritingTask,
  startOutlineAdjustmentTask,
  startOutlineTask,
  startParametersTask,
  type FeasibilityTaskDeps,
} from '../feasibility-report/tasks';
import {
  cancelActiveFeasibilityTask,
  errorMessage,
  requestPauseFeasibilityContent,
} from '../feasibility-report/taskManager';
import { TASK_FIELD_LABELS } from '../feasibility-report/types';

function bad(reply: FastifyReply, error: unknown, fallback: string, code = 400): FastifyReply {
  return reply.code(code).send({ error: errorMessage(error, fallback) });
}

export async function feasibilityReportRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;
  const bodyOf = (req: FastifyRequest): Record<string, unknown> => {
    const body = (req as FastifyRequest & { body: unknown }).body;
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
  };
  const projectIdOf = (req: FastifyRequest): number => Number(getProjectId(req));

  const taskDepsFor = async (projectId: number): Promise<FeasibilityTaskDeps> => {
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
    if (!project) throw new Error('项目不存在');
    const config = await buildMerged(prisma, project.ownerId);
    const aiService = getAiService();
    return {
      ai: {
        chat: (request) => aiService.chat({ ...config, __sseProjectId: projectId }, request),
        requestJson: (request) => aiService.requestJson({ ...config, __sseProjectId: projectId }, request),
      },
      aiConfig: config,
      knowledgeBaseService: createKnowledgeBaseStore(prisma),
    };
  };

  const finishStart = async (started: { done: Promise<void> }, projectId: number) => {
    started.done.catch(() => undefined);
    return loadFeasibilityState(projectId);
  };

  app.get('/feasibility-report/state', async (req) => loadFeasibilityState(projectIdOf(req)));

  app.post('/feasibility-report/step', async (req, reply) => {
    try {
      return await updateStep(projectIdOf(req), bodyOf(req).step);
    } catch (error) {
      return bad(reply, error, '保存步骤失败');
    }
  });

  app.post('/feasibility-report/project-info', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      await cancelActiveFeasibilityTask(projectId, '项目信息已更新，后台任务已取消');
      return await saveProjectInfo(projectId, bodyOf(req).projectInfo, { clearDownstream: true });
    } catch (error) {
      return bad(reply, error, '保存项目资料失败');
    }
  });

  app.post('/feasibility-report/import-sources', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      const { docs, errors, officeMissing } = await collectParsedImports(req);
      if (!docs.length) {
        const message = errors[0] || (officeMissing ? '缺少 LibreOffice，无法解析该旧版 Office 文档，请转换为 .docx 后重试' : '未导入文件');
        return reply.code(officeMissing ? 415 : 422).send({ error: message, officeMissing, errors });
      }
      await cancelActiveFeasibilityTask(projectId, '可研资料已更新，后台任务已取消');
      const state = await importParsedSources(projectId, docs.map((doc) => ({
        fileName: doc.fileName,
        markdown: doc.markdown,
        parserLabel: doc.parserLabel,
      })));
      return {
        success: true,
        message: `已导入 ${docs.length} 份资料${errors.length ? `，${errors.length} 份解析失败` : ''}`,
        state,
        errors,
      };
    } catch (error) {
      return bad(reply, error, '导入资料失败', 422);
    }
  });

  app.post('/feasibility-report/remove-source', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      await cancelActiveFeasibilityTask(projectId, '可研资料已更新，后台任务已取消');
      const result = await removeSourceDocument(projectId, bodyOf(req).sourceId);
      return result;
    } catch (error) {
      return bad(reply, error, '移除资料失败');
    }
  });

  app.get('/feasibility-report/sources/:sourceId/markdown', async (req, reply) => {
    try {
      const sourceId = String((req.params as { sourceId?: string }).sourceId || '');
      const markdown = await readSourceMarkdown(projectIdOf(req), sourceId);
      return { markdown };
    } catch (error) {
      return bad(reply, error, '读取资料失败');
    }
  });

  app.post('/feasibility-report/analysis', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      await cancelActiveFeasibilityTask(projectId, '资料分析已更新，后台任务已取消');
      return await saveAnalysis(projectId, bodyOf(req).markdown);
    } catch (error) {
      return bad(reply, error, '保存资料分析失败');
    }
  });

  app.post('/feasibility-report/outline-config', async (req, reply) => {
    try {
      return await saveOutlineConfig(projectIdOf(req), bodyOf(req));
    } catch (error) {
      return bad(reply, error, '保存目录配置失败');
    }
  });

  app.post('/feasibility-report/outline', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      await cancelActiveFeasibilityTask(projectId, '报告目录已更新，后台任务已取消');
      return await saveOutline(projectId, bodyOf(req));
    } catch (error) {
      return bad(reply, error, '保存报告目录失败');
    }
  });

  app.post('/feasibility-report/key-parameters', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      await cancelActiveFeasibilityTask(projectId, '关键参数已更新，后台任务已取消');
      return await saveKeyParameters(projectId, bodyOf(req).markdown);
    } catch (error) {
      return bad(reply, error, '保存关键参数失败');
    }
  });

  app.post('/feasibility-report/chapter-content', async (req, reply) => {
    try {
      return await saveChapterContent(projectIdOf(req), bodyOf(req) as { nodeId?: unknown; content?: unknown });
    } catch (error) {
      return bad(reply, error, '保存章节正文失败');
    }
  });

  app.post('/feasibility-report/clear', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      await cancelActiveFeasibilityTask(projectId, '可研报告已重置，后台任务已取消');
      const state = await clearFeasibilityReport(projectId);
      return { success: true, message: '已重置可研报告工作区', state };
    } catch (error) {
      return bad(reply, error, '重置可研报告失败');
    }
  });

  // ── 后台任务 ──────────────────────────────────────────────────────────────
  app.post('/feasibility-report/start-analysis', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      const deps = await taskDepsFor(projectId);
      const started = await startAnalysisTask(projectId, deps);
      return await finishStart(started, projectId);
    } catch (error) {
      return bad(reply, error, '启动资料分析失败');
    }
  });

  app.post('/feasibility-report/start-outline', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      const body = bodyOf(req);
      const config = {
        outlineTemplate: body.outlineTemplate,
        targetWords: body.targetWords,
        referenceDocumentIds: body.referenceDocumentIds,
      };
      const deps = await taskDepsFor(projectId);
      const started = await startOutlineTask(projectId, deps, config);
      return await finishStart(started, projectId);
    } catch (error) {
      return bad(reply, error, '启动目录生成失败');
    }
  });

  app.post('/feasibility-report/start-outline-adjustment', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      const deps = await taskDepsFor(projectId);
      const started = await startOutlineAdjustmentTask(projectId, bodyOf(req), deps);
      return await finishStart(started, projectId);
    } catch (error) {
      return bad(reply, error, '启动目录调整失败');
    }
  });

  app.post('/feasibility-report/start-parameters', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      const deps = await taskDepsFor(projectId);
      const started = await startParametersTask(projectId, deps);
      return await finishStart(started, projectId);
    } catch (error) {
      return bad(reply, error, '启动关键参数生成失败');
    }
  });

  app.post('/feasibility-report/start-content', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      const deps = await taskDepsFor(projectId);
      const started = await startContentTask(projectId, bodyOf(req), deps);
      return await finishStart(started, projectId);
    } catch (error) {
      return bad(reply, error, '启动正文生成失败');
    }
  });

  app.post('/feasibility-report/pause-content', async (req, reply) => {
    try {
      return await requestPauseFeasibilityContent(projectIdOf(req));
    } catch (error) {
      return bad(reply, error, '暂停正文生成失败');
    }
  });

  app.post('/feasibility-report/start-human-writing', async (req, reply) => {
    const projectId = projectIdOf(req);
    try {
      const deps = await taskDepsFor(projectId);
      const started = await startHumanWritingTask(projectId, deps);
      return await finishStart(started, projectId);
    } catch (error) {
      return bad(reply, error, '启动自然化审校失败');
    }
  });

  // 诊断用：列出任务中文名（避免前端重复硬编码时不一致；同时也验证功能字段完整）。
  app.get('/feasibility-report/task-labels', async () => TASK_FIELD_LABELS);
}
