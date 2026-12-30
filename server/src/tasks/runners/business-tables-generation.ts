// P0-2 商务表格生成 runner：把原 /technical-plan/business-tables/generate 同步流程
// 纳入任务引擎，对每个商务表格叶子生成 Markdown 并保存为章节正文，逐项上报进度、支持取消。
import { createTechnicalPlanStore } from '../../technical-plan/store';
import {
  collectBusinessTableLeaves,
  generateBusinessTableContent,
  type BusinessTableContext,
} from '../../technical-plan/businessTables';
import type { TaskRunner, TaskRunnerContext } from '../types';
import { createTaskCancelledError, createTaskProgress } from '../utils/taskProgress';

export interface BusinessTablesGenerationDeps {
  /** 测试注入：读取技术方案状态。 */
  loadPlan?: (projectId: number) => Promise<Record<string, unknown>>;
  /** 测试注入：保存章节正文。 */
  saveChapterContent?: (projectId: number, patch: { nodeId: string; content: string }) => Promise<unknown>;
  /** 测试注入：调用 AI 生成单个表格；默认走 ctx.aiService.chat。 */
  chat?: (request: Record<string, unknown>) => Promise<string>;
}

interface GeneratedTable {
  id: string;
  title: string;
  contentMode: string;
  content: string;
}

export async function executeBusinessTablesGeneration(
  ctx: TaskRunnerContext,
  deps: BusinessTablesGenerationDeps = {},
): Promise<void> {
  const progress = createTaskProgress(ctx.updateTask, '开始生成商务表格', 5);
  progress.publish('开始生成商务表格', 5);
  const isCancelled = () => Boolean(ctx.taskControl.signal?.aborted);
  const store = createTechnicalPlanStore(ctx.prisma);
  const loadPlan = deps.loadPlan
    ?? (async (projectId: number) => (await store.loadTechnicalPlan(projectId)) as unknown as Record<string, unknown>);
  const saveChapterContent = deps.saveChapterContent
    ?? (async (projectId: number, patch: { nodeId: string; content: string }) => store.saveChapterContent(projectId, patch));
  const chat = async (request: Record<string, unknown>): Promise<string> => {
    if (isCancelled()) throw createTaskCancelledError();
    const result = deps.chat ? await deps.chat(request) : await ctx.aiService.chat(request);
    if (isCancelled()) throw createTaskCancelledError();
    return result;
  };

  try {
    const plan = await loadPlan(ctx.projectId);
    const outline = (plan.outlineData as { outline?: Array<Record<string, unknown>> } | null)?.outline || [];
    const allLeaves = collectBusinessTableLeaves(outline);
    const itemId = typeof ctx.payload.itemId === 'string' ? ctx.payload.itemId : '';
    const itemIds = Array.isArray(ctx.payload.itemIds) ? ctx.payload.itemIds.map((id) => String(id || '')) : [];
    const requestedIds = new Set<string>([itemId, ...itemIds].filter(Boolean));
    const targets = requestedIds.size ? allLeaves.filter((leaf) => requestedIds.has(leaf.id)) : allLeaves;
    if (!targets.length) {
      throw new Error(
        requestedIds.size
          ? '指定的章节不是可自动生成的商务表格（支持 rule-page / bid-opening-summary / priced-boq / itemized-pricing / energy-eco-list / product-config-list）。'
          : '当前目录没有可自动生成的商务表格章节（支持 rule-page / bid-opening-summary / priced-boq / itemized-pricing / energy-eco-list / product-config-list）。',
      );
    }
    progress.publish(`共 ${targets.length} 个商务表格待生成`, 10);
    const context: BusinessTableContext = {
      projectOverview: String(plan.projectOverview || ''),
      techRequirements: String(plan.techRequirements || ''),
      bidAnalysisTasks: (plan.bidAnalysisTasks as BusinessTableContext['bidAnalysisTasks']) || {},
      globalFacts: (plan.globalFacts as BusinessTableContext['globalFacts']) || [],
      outline,
      bidSectionMode: String(plan.bidSectionMode || ''),
      selectedSectionTitle: String(((plan.tenderFile as { selectedSectionTitle?: string } | null | undefined)?.selectedSectionTitle) || ''),
    };
    const generated: GeneratedTable[] = [];
    const warnings: string[] = [];
    for (let index = 0; index < targets.length; index += 1) {
      if (isCancelled()) throw createTaskCancelledError();
      const leaf = targets[index];
      const baseProgress = 10 + Math.round((index / targets.length) * 80);
      progress.publish(`正在生成：${leaf.title}`, baseProgress);
      try {
        const content = await generateBusinessTableContent({ leaf, context }, chat);
        if (isCancelled()) throw createTaskCancelledError();
        await saveChapterContent(ctx.projectId, { nodeId: leaf.id, content });
        generated.push({ id: leaf.id, title: leaf.title, contentMode: leaf.contentMode, content });
        progress.publish(`已生成：${leaf.title}`, baseProgress + Math.round(80 / targets.length));
      } catch (error) {
        if (isCancelled()) throw createTaskCancelledError();
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`${leaf.title}：${message}`);
        progress.publish(`生成失败：${leaf.title}：${message}`, baseProgress);
      }
    }
    if (!generated.length) {
      throw new Error(warnings.join('；') || '商务表格生成失败。');
    }
    await progress.finish(
      `商务表格生成完成：成功 ${generated.length} 个${warnings.length ? `，失败 ${warnings.length} 个` : ''}`,
      { stats: { generated: generated.map((item) => item.id), warnings } },
    );
  } catch (error) {
    await progress.flush();
    throw error;
  }
}

export const runBusinessTablesGenerationTask: TaskRunner = (ctx) => executeBusinessTablesGeneration(ctx);
