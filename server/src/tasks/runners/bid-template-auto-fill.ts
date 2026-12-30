// P0-3 商务模板普通字段 AI 自动填值 runner：装配项目/招标解析/全局事实/资信库上下文，
// 调用 autoFillBidTemplateFields 生成逐项建议与 needs_review 标记，结果写入任务 stats 供前端恢复。
import { createBidTemplateService } from '../../technical-plan/bidTemplate';
import { createTechnicalPlanStore } from '../../technical-plan/store';
import {
  autoFillBidTemplateFields,
  type BidTemplateAutoFillInput,
} from '../../technical-plan/bidTemplateAutoFill';
import { loadCredentialSnapshot } from '../../credential-library/store';
import {
  buildCredentialFacts,
  formatCredentialFactsForPrompt,
  hasCredentialFacts,
} from '../../credential-library/facts';
import type { TaskRunner, TaskRunnerContext } from '../types';
import { createTaskCancelledError, createTaskProgress } from '../utils/taskProgress';

export interface BidTemplateAutoFillRunnerDeps {
  /** 测试注入：默认从真实服务与 Prisma 装配上下文。 */
  loadInput?: (ctx: TaskRunnerContext) => Promise<BidTemplateAutoFillInput>;
  /** 测试注入：默认调用 autoFillBidTemplateFields。 */
  runAutoFill?: typeof autoFillBidTemplateFields;
}

export async function loadBidTemplateAutoFillInput(ctx: TaskRunnerContext): Promise<BidTemplateAutoFillInput> {
  const service = createBidTemplateService({ prisma: ctx.prisma });
  const state = await service.readBidTemplateState(ctx.projectId);
  const fields = state.fields?.fields || [];
  if (!fields.length) {
    throw new Error('尚未生成商务模板字段，请先完成商务模板抽取。');
  }
  const store = createTechnicalPlanStore(ctx.prisma);
  const plan = (await store.loadTechnicalPlan(ctx.projectId)) as unknown as Record<string, unknown>;
  const project = await ctx.prisma.project.findUnique({
    where: { id: ctx.projectId },
    select: { name: true, projectCode: true, bidderName: true, description: true },
  });
  let credentialFacts = '';
  try {
    const snapshot = await loadCredentialSnapshot(ctx.prisma);
    const facts = buildCredentialFacts(snapshot);
    if (hasCredentialFacts(facts)) credentialFacts = formatCredentialFactsForPrompt(facts);
  } catch {
    credentialFacts = '';
  }
  const analysisTasks = (plan.bidAnalysisTasks || {}) as Record<string, { label?: string; status?: string; content?: string }>;
  const tenderAnalysis = Object.values(analysisTasks)
    .filter((item) => item?.content && (!item.status || item.status === 'success'))
    .map((item) => `### ${item.label || '招标解析'}\n${item.content}`)
    .join('\n\n');
  const globalFacts = Array.isArray(plan.globalFacts)
    ? (plan.globalFacts as Array<{ title?: string; content?: string }>)
      .map((item) => `## ${item.title || '全局事实'}\n${item.content || ''}`)
      .join('\n\n')
    : '';
  let tenderExcerpt = '';
  try {
    tenderExcerpt = await store.readTenderMarkdown(ctx.projectId);
  } catch {
    tenderExcerpt = '';
  }
  return {
    fields,
    existingValues: state.values || {},
    context: {
      project: {
        name: project?.name || '',
        projectCode: project?.projectCode || '',
        bidderName: project?.bidderName || '',
        description: project?.description || '',
      },
      tenderAnalysis,
      globalFacts,
      credentialFacts,
      tenderExcerpt,
    },
  };
}

export function createBidTemplateAutoFillRunner(deps: BidTemplateAutoFillRunnerDeps = {}): TaskRunner {
  return async (ctx: TaskRunnerContext) => {
    const progress = createTaskProgress(ctx.updateTask, '开始预填商务模板普通字段', 5);
    progress.publish('开始预填商务模板普通字段', 5);
    const isCancelled = () => Boolean(ctx.taskControl.signal?.aborted);
    const requestJson = async (request: Record<string, unknown>) => {
      if (isCancelled()) throw createTaskCancelledError();
      const result = await ctx.aiService.requestJson(request);
      if (isCancelled()) throw createTaskCancelledError();
      return result;
    };
    try {
      const input = await (deps.loadInput || loadBidTemplateAutoFillInput)(ctx);
      if (isCancelled()) throw createTaskCancelledError();
      const result = await (deps.runAutoFill || autoFillBidTemplateFields)(input, {
        requestJson,
        onProgress: (message, nextProgress) => progress.publish(message, nextProgress),
        shouldCancel: isCancelled,
      });
      if (isCancelled()) throw createTaskCancelledError();
      await progress.finish(
        `普通字段预填完成：${result.summary.candidates} 个候选，${result.summary.suggested} 个可回填，${result.summary.blank} 个留空，${result.summary.needsReview} 个待人工核对`,
        {
          stats: {
            suggestions: result.suggestions,
            summary: result.summary,
            warnings: result.warnings,
            generatedAt: result.generatedAt,
          },
        },
      );
    } catch (error) {
      await progress.flush();
      throw error;
    }
  };
}

export const runBidTemplateAutoFillTask = createBidTemplateAutoFillRunner();
