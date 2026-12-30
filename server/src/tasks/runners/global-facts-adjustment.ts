// P0-4 全局事实 AI 调整 runner：读取当前全局事实 → AI 生成完整调整结果 → 结构校验 → 整组保存。
// 校验失败时在保存前抛错（不写库）；支持 SSE 日志与 /tasks/cancel 取消。
import { createTechnicalPlanStore, type GlobalFactGroupState } from '../../technical-plan/store';
import {
  buildGlobalFactsAdjustmentMessages,
  normalizeAdjustedGlobalFacts,
} from '../../technical-plan/globalFactsAdjustment';
import type { TaskRunner, TaskRunnerContext } from '../types';
import { createTaskCancelledError, createTaskProgress } from '../utils/taskProgress';

export interface GlobalFactsAdjustmentRunnerDeps {
  loadPlan?: (projectId: number) => Promise<Record<string, unknown>>;
  saveGlobalFacts?: (projectId: number, globalFacts: unknown) => Promise<unknown>;
}

export function createGlobalFactsAdjustmentRunner(deps: GlobalFactsAdjustmentRunnerDeps = {}): TaskRunner {
  return async (ctx: TaskRunnerContext) => {
    const requirement = String(ctx.payload.requirement ?? '').trim();
    if (!requirement) throw new Error('调整要求不能为空');
    const progress = createTaskProgress(ctx.updateTask, '开始 AI 调整全局事实', 8);
    progress.publish('开始 AI 调整全局事实', 8);
    const isCancelled = () => Boolean(ctx.taskControl.signal?.aborted);
    const store = createTechnicalPlanStore(ctx.prisma);
    const loadPlan = deps.loadPlan
      || (async (projectId: number) => (await store.loadTechnicalPlan(projectId)) as unknown as Record<string, unknown>);
    const saveGlobalFacts = deps.saveGlobalFacts
      || (async (projectId: number, globalFacts: unknown) => store.saveGlobalFacts(projectId, globalFacts));
    try {
      const plan = await loadPlan(ctx.projectId);
      const current = Array.isArray(plan.globalFacts) ? plan.globalFacts as GlobalFactGroupState[] : [];
      if (!current.length) {
        throw new Error('当前没有可调整的全局事实，请先完成全局事实设定');
      }
      progress.publish('已读取当前全局事实', 15);
      if (isCancelled()) throw createTaskCancelledError();
      progress.publish('正在请求 AI 调整全局事实', 30);
      const response = await ctx.aiService.requestJson({
        messages: buildGlobalFactsAdjustmentMessages(current, requirement),
        temperature: 0.1,
        logTitle: '全局事实 AI 调整',
      });
      if (isCancelled()) throw createTaskCancelledError();
      progress.publish('正在校验调整后的全局事实结构', 70);
      const normalized = normalizeAdjustedGlobalFacts(current, response);
      if (isCancelled()) throw createTaskCancelledError();
      progress.publish(
        `结构校验通过：新增 ${normalized.stats.added}、删除 ${normalized.stats.removed}、修改 ${normalized.stats.modified} 组，正在保存`,
        85,
      );
      await saveGlobalFacts(ctx.projectId, normalized.globalFacts);
      await progress.finish(`全局事实 AI 调整完成：${normalized.summary}`, {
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

export const runGlobalFactsAdjustmentTask = createGlobalFactsAdjustmentRunner();
