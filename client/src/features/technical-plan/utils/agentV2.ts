import type { AgentV2TaskSummary } from '../types';

const PHASE_LABELS: Record<string, string> = {
  planning: '规划',
  executing: '执行',
  validating: '校验',
  repairing: '修复/诊断',
  completed: '完成',
  failed: '失败',
  fallback: '降级',
};

export function getAgentV2PhaseLabel(phase?: string): string {
  return PHASE_LABELS[String(phase || '')] || '处理中';
}

/** 服务端 task.stats.agent_v2 → 页面阶段摘要。无状态时返回空串。 */
export function describeAgentV2State(agentV2?: AgentV2TaskSummary | null): string {
  if (!agentV2) return '';
  const rounds = `执行 ${agentV2.attempt} 次 · 修复 ${agentV2.repair_rounds}/${agentV2.max_repair_rounds} 轮 · 诊断 ${agentV2.diagnostic_rounds}/${agentV2.max_diagnostic_rounds} 次`;
  if (agentV2.degraded) {
    return `Agent V2 已降级到旧流程完成（${rounds}）`;
  }
  if (agentV2.status === 'completed') {
    return `Agent V2 已完成（${rounds}）`;
  }
  if (agentV2.status === 'failed' || agentV2.status === 'cancelled' || agentV2.status === 'interrupted') {
    return `Agent V2 已停止（${getAgentV2PhaseLabel(agentV2.phase)} · ${rounds}）`;
  }
  return `Agent V2 阶段：${getAgentV2PhaseLabel(agentV2.phase)} · ${rounds}`;
}
