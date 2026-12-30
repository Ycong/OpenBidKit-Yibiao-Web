// P0-4 目录 AI 调整 runner：读取当前目录 → AI 生成完整调整结果 → 结构校验 → 整树保存。
// 校验失败时在保存前抛错（不写库，等价自动回滚）；支持 SSE 日志与 /tasks/cancel 取消。
import { createTechnicalPlanStore, type OutlineData } from '../../technical-plan/store';
import {
  buildOutlineAdjustmentMessages,
  normalizeAdjustedOutline,
} from '../../technical-plan/outlineAdjustment';
import type { TaskRunner, TaskRunnerContext } from '../types';
import { createTaskCancelledError, createTaskProgress } from '../utils/taskProgress';

export interface OutlineAdjustmentRunnerDeps {
  loadPlan?: (projectId: number) => Promise<Record<string, unknown>>;
  saveOutline?: (projectId: number, payload: unknown) => Promise<unknown>;
}

export function createOutlineAdjustmentRunner(deps: OutlineAdjustmentRunnerDeps = {}): TaskRunner {
  return async (ctx: TaskRunnerContext) => {
    const requirement = String(ctx.payload.requirement ?? '').trim();
    if (!requirement) throw new Error('调整要求不能为空');
    const progress = createTaskProgress(ctx.updateTask, '开始 AI 调整目录', 8);
    progress.publish('开始 AI 调整目录', 8);
    const isCancelled = () => Boolean(ctx.taskControl.signal?.aborted);
    const store = createTechnicalPlanStore(ctx.prisma);
    const loadPlan = deps.loadPlan
      || (async (projectId: number) => (await store.loadTechnicalPlan(projectId)) as unknown as Record<string, unknown>);
    const saveOutline = deps.saveOutline
      || (async (projectId: number, payload: unknown) => store.saveOutline(projectId, payload));
    try {
      const plan = await loadPlan(ctx.projectId);
      const current = plan.outlineData as OutlineData | null | undefined;
      if (!current?.outline?.length) {
        throw new Error('当前没有可调整的目录，请先完成目录生成');
      }
      progress.publish('已读取当前目录', 15);
      if (isCancelled()) throw createTaskCancelledError();
      progress.publish('正在请求 AI 调整目录', 30);
      const response = await ctx.aiService.requestJson({
        messages: buildOutlineAdjustmentMessages(current, requirement),
        temperature: 0.1,
        logTitle: '目录 AI 调整',
      });
      if (isCancelled()) throw createTaskCancelledError();
      progress.publish('正在校验调整后的目录结构', 70);
      const normalized = normalizeAdjustedOutline(current, response);
      if (isCancelled()) throw createTaskCancelledError();
      progress.publish(
        `结构校验通过：新增 ${normalized.stats.added}、删除 ${normalized.stats.removed}、重命名 ${normalized.stats.renamed} 个节点，正在保存`,
        85,
      );
      await saveOutline(ctx.projectId, { outlineData: normalized.outlineData, reason: 'replace' });
      await progress.finish(`目录 AI 调整完成：${normalized.summary}`, {
        stats: {
          adjustment: {
            requirement,
            summary: normalized.summary,
            ...normalized.stats,
          },
        },
      });
    } catch (error) {
      await progress.flush();
      throw error;
    }
  };
}

export const runOutlineAdjustmentTask = createOutlineAdjustmentRunner();
