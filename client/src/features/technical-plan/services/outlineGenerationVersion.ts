import type { TechnicalPlanWorkflowKind } from '../types';

/**
 * 目录生成主流程默认使用 V2（多阶段状态机）。
 * 原方案扩写暂不发送 V2 标记，由服务端继续走现有 legacy 流程；
 * Agent 不可用等其他回退仍由服务端 runner 统一处理。
 */
export function outlineGenerationVersionForWorkflow(workflowKind: TechnicalPlanWorkflowKind): 'v2' | undefined {
  return workflowKind === 'existing-plan-expansion' ? undefined : 'v2';
}
