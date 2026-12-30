// P0-2 商务模板规则表编制 runner：把原同步 HTTP 的 AI 规则表生成 + Word 回填校验修复
// 纳入任务引擎，支持项目锁、SSE 日志与 /tasks/cancel 取消。
import { createBidTemplateService } from '../../technical-plan/bidTemplate';
import type { TaskRunner, TaskRunnerContext } from '../types';
import { createTaskCancelledError, createTaskProgress } from '../utils/taskProgress';

type BidTemplateService = ReturnType<typeof createBidTemplateService>;

export interface BidTemplateRuleTablesRunnerDeps {
  /** 测试注入：默认用 ctx.prisma 创建真实服务。 */
  createService?: () => Pick<BidTemplateService, 'generateBidTemplateRuleTables'>;
}

export function createBidTemplateRuleTablesRunner(deps: BidTemplateRuleTablesRunnerDeps = {}): TaskRunner {
  return async (ctx: TaskRunnerContext) => {
    const progress = createTaskProgress(ctx.updateTask, '开始编制规则表', 8);
    progress.publish('开始编制规则表', 8);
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
      const result = await service.generateBidTemplateRuleTables(ctx.projectId, {
        requestJson,
        onProgress: (message, nextProgress) => progress.publish(message, nextProgress),
        shouldCancel: isCancelled,
      });
      if (isCancelled()) throw createTaskCancelledError();
      await progress.finish(
        `规则表编制完成：${result.tableCount} 张表、${result.rowCount} 行，AI 修复 ${result.repairRounds} 轮${result.unresolved.length ? `，${result.unresolved.length} 项待人工核对` : ''}`,
        { stats: { tableCount: result.tableCount, rowCount: result.rowCount, repairRounds: result.repairRounds, unresolved: result.unresolved, warnings: result.warnings } },
      );
    } catch (error) {
      await progress.flush();
      throw error;
    }
  };
}

export const runBidTemplateRuleTablesTask = createBidTemplateRuleTablesRunner();
