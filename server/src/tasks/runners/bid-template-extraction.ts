// P0-2 商务模板抽取 runner：把原同步 HTTP 的抽取流程纳入任务引擎，
// 复用 technical-plan/bidTemplate 的 extractBidTemplate（OpenXmlHelper + AI/local 分类），
// 由任务引擎提供项目锁、SSE 进度广播与 /tasks/cancel 取消信号。
import { createBidTemplateService } from '../../technical-plan/bidTemplate';
import type { TaskRunner, TaskRunnerContext } from '../types';
import { createTaskCancelledError, createTaskProgress } from '../utils/taskProgress';

type BidTemplateService = ReturnType<typeof createBidTemplateService>;

export interface BidTemplateExtractionRunnerDeps {
  /** 测试注入：默认用 ctx.prisma 创建真实服务。 */
  createService?: () => Pick<BidTemplateService, 'extractBidTemplate'>;
}

export function createBidTemplateExtractionRunner(deps: BidTemplateExtractionRunnerDeps = {}): TaskRunner {
  return async (ctx: TaskRunnerContext) => {
    const progress = createTaskProgress(ctx.updateTask, '开始抽取商务模板', 5);
    progress.publish('开始抽取商务模板', 5);
    const isCancelled = () => Boolean(ctx.taskControl.signal?.aborted);
    const requestJson = async (request: Record<string, unknown>) => {
      if (isCancelled()) throw createTaskCancelledError();
      const result = await ctx.aiService.requestJson(request);
      if (isCancelled()) throw createTaskCancelledError();
      return result;
    };
    try {
      const service = deps.createService
        ? deps.createService()
        : createBidTemplateService({ prisma: ctx.prisma });
      const rawSelections = ctx.payload.sourceSelections ?? ctx.payload.source_selections ?? ctx.payload.chapter_sources;
      const sourceSelections = rawSelections && typeof rawSelections === 'object' && !Array.isArray(rawSelections)
        ? Object.fromEntries(
          Object.entries(rawSelections as Record<string, unknown>)
            .map(([key, value]) => [String(key || '').trim(), typeof value === 'string' ? value.trim() : ''])
            .filter(([key, value]) => key && value),
        )
        : undefined;
      const result = await service.extractBidTemplate(ctx.projectId, {
        requestJson,
        sourceSelections,
        onProgress: (message, nextProgress) => progress.publish(message, nextProgress),
        shouldCancel: isCancelled,
      });
      if (isCancelled()) throw createTaskCancelledError();
      const sourceLabel = result.classificationSource === 'ai'
        ? 'AI 分类'
        : result.classificationSource === 'local'
          ? '本地规则分类'
          : '无分类';
      await progress.finish(
        `商务模板抽取完成：扫描 ${result.candidateCount} 个候选字段，生成 ${result.fieldCount} 个可填字段（${sourceLabel}）`,
      );
    } catch (error) {
      await progress.flush();
      throw error;
    }
  };
}

export const runBidTemplateExtractionTask = createBidTemplateExtractionRunner();
