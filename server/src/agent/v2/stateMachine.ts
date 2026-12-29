// Agent V2 多阶段状态机纯函数与提交策略（移植桌面 piSubmissionPolicy / piStageLoopGuard 的纯逻辑）。
// 不读写文件、不访问网络，便于直接测试。

import type {
  AgentV2Issue,
  AgentV2LoopGuardResult,
  AgentV2Phase,
  AgentV2StageKind,
  AgentV2StageStat,
  AgentV2StageStatus,
  AgentV2State,
  AgentV2StateSummary,
  AgentV2SubmissionDecision,
  AgentV2ValidationReport,
} from './types';

const MAX_STATE_LOGS = 500;
const TERMINAL_STATUSES: AgentV2State['status'][] = ['completed', 'failed', 'cancelled'];

function nowIso(): string {
  return new Date().toISOString();
}

export function isTerminalAgentV2Status(status: unknown): boolean {
  return TERMINAL_STATUSES.includes(status as AgentV2State['status']);
}

export function createAgentV2State(input: {
  projectId: number;
  taskType: string;
  taskId: string;
  title: string;
  maxRepairRounds?: number;
  maxDiagnosticRounds?: number;
}): AgentV2State {
  const now = nowIso();
  return {
    version: 1,
    project_id: input.projectId,
    task_type: input.taskType,
    task_id: input.taskId,
    title: input.title,
    status: 'running',
    phase: 'planning',
    created_at: now,
    updated_at: now,
    logs: [],
    stages: [],
    attempt: 0,
    repair_rounds: 0,
    diagnostic_rounds: 0,
    max_repair_rounds: normalizeRoundLimit(input.maxRepairRounds, 2),
    max_diagnostic_rounds: normalizeRoundLimit(input.maxDiagnosticRounds, 2),
    issues: [],
    stall_count: 0,
    degraded: false,
    resumed_count: 0,
    // 运行中的新任务同样可恢复：进程重启/异常中断后由下一次同名任务读取检查点续跑。
    resumable: true,
  };
}

function normalizeRoundLimit(value: unknown, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return fallback;
  return Math.min(10, Math.floor(number));
}

export function appendAgentV2Log(state: AgentV2State, message: string, limit = MAX_STATE_LOGS): AgentV2State {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return state;
  const logs = [...state.logs, text];
  if (logs.length > limit) logs.splice(0, logs.length - limit);
  return { ...state, logs, updated_at: nowIso() };
}

function stageCounters(kind: AgentV2StageKind, phase: AgentV2Phase): Pick<AgentV2StageStat, 'label' | 'attempts' | 'repairs' | 'diagnostics'> {
  if (kind === 'execute') {
    return { label: phase === 'repairing' ? '修复执行' : '执行', attempts: 1, repairs: 0, diagnostics: 0 };
  }
  if (kind === 'repair') return { label: '修复', attempts: 0, repairs: 1, diagnostics: 0 };
  if (kind === 'diagnose') return { label: '诊断', attempts: 0, repairs: 0, diagnostics: 1 };
  if (kind === 'validate') return { label: '校验', attempts: 0, repairs: 0, diagnostics: 0 };
  if (kind === 'complete') return { label: '完成', attempts: 0, repairs: 0, diagnostics: 0 };
  if (kind === 'fail') return { label: '失败', attempts: 0, repairs: 0, diagnostics: 0 };
  return { label: '规划', attempts: 0, repairs: 0, diagnostics: 0 };
}

/** 开始一个新阶段（每次执行/校验/修复/诊断都会生成独立阶段统计，便于展示完整时间线）。 */
export function beginAgentV2Stage(
  state: AgentV2State,
  phase: AgentV2Phase,
  kind: AgentV2StageKind,
  message?: string,
): AgentV2State {
  const now = nowIso();
  const stat: AgentV2StageStat = {
    phase,
    ...stageCounters(kind, phase),
    kind,
    status: 'running',
    started_at: now,
    ...(message ? { message } : {}),
  };
  let next: AgentV2State = {
    ...state,
    status: 'running',
    phase,
    updated_at: now,
    stages: [...state.stages, stat],
    attempt: kind === 'execute' ? state.attempt + 1 : state.attempt,
  };
  if (kind === 'diagnose') next = { ...next, diagnostic_rounds: state.diagnostic_rounds + 1 };
  if (kind === 'repair') next = { ...next, repair_rounds: state.repair_rounds + 1 };
  return next;
}

export function endAgentV2Stage(
  state: AgentV2State,
  status: AgentV2StageStatus,
  message?: string,
): AgentV2State {
  const now = nowIso();
  const stages = [...state.stages];
  for (let index = stages.length - 1; index >= 0; index -= 1) {
    const stage = stages[index];
    if (stage.status !== 'running') continue;
    stages[index] = {
      ...stage,
      status,
      finished_at: now,
      duration_ms: Math.max(0, Date.parse(now) - Date.parse(stage.started_at)),
      message: message || stage.message,
    };
    break;
  }
  const next: AgentV2State = { ...state, stages, updated_at: now };
  return next;
}

export function setAgentV2Issues(state: AgentV2State, issues: AgentV2Issue[]): AgentV2State {
  return { ...state, issues: issues.map((issue) => ({ ...issue })), updated_at: nowIso() };
}

export function agentV2IssueSignature(issues: AgentV2Issue[] | undefined): string {
  return (issues || [])
    .map((issue) => `${issue.severity || 'blocking'}:${issue.path || ''}:${issue.message}`)
    .join('\n');
}

export function markAgentV2Resumed(state: AgentV2State, taskId: string): AgentV2State {
  const now = nowIso();
  const stages = state.stages.map((stage) => (
    stage.status === 'running'
      ? {
        ...stage,
        status: 'error' as const,
        finished_at: now,
        duration_ms: Math.max(0, Date.parse(now) - Date.parse(stage.started_at)),
        message: stage.message || '上次运行中断',
      }
      : stage
  ));
  return {
    ...state,
    task_id: taskId || state.task_id,
    status: 'running',
    resumable: true,
    resumed_count: (state.resumed_count || 0) + 1,
    stages,
    updated_at: now,
  };
}

/** 进程重启后发现仍为 running 的检查点：标记 interrupted，保留阶段/日志/轮次供续跑。 */
export function markAgentV2Interrupted(state: AgentV2State): AgentV2State {
  if (state.status !== 'running') return state;
  const now = nowIso();
  const next = { ...state, status: 'interrupted' as const, updated_at: now };
  return appendAgentV2Log(next, '检测到上次 Agent V2 任务未正常结束，检查点已标记为中断，可从当前阶段恢复。');
}

export function markAgentV2Completed(state: AgentV2State): AgentV2State {
  const now = nowIso();
  return {
    ...state,
    status: 'completed',
    phase: 'completed',
    completed_at: now,
    updated_at: now,
    resumable: false,
    error: undefined,
    error_code: undefined,
  };
}

export function markAgentV2Failed(state: AgentV2State, error: unknown, code?: string): AgentV2State {
  const now = nowIso();
  const message = error instanceof Error ? error.message : String(error ?? '未知错误');
  return {
    ...state,
    status: 'failed',
    phase: 'failed',
    resumable: false,
    error: message || '未知错误',
    error_code: code || (error as { code?: string } | null)?.code,
    updated_at: now,
  };
}

export function markAgentV2Cancelled(state: AgentV2State, reason: unknown): AgentV2State {
  const now = nowIso();
  const message = reason instanceof Error ? reason.message : String(reason || '任务已取消');
  return {
    ...state,
    status: 'cancelled',
    resumable: false,
    error: message || '任务已取消',
    error_code: 'TASK_CANCELLED',
    updated_at: now,
  };
}

export function markAgentV2Degraded(state: AgentV2State, reason: string): AgentV2State {
  const now = nowIso();
  return {
    ...state,
    status: 'completed',
    phase: 'fallback',
    completed_at: now,
    updated_at: now,
    resumable: false,
    degraded: true,
    fallback_reason: reason,
  };
}

export function getAgentV2Progress(state: AgentV2State): number {
  if (state.status === 'completed') return 95;
  if (state.phase === 'planning') return 8;
  if (state.phase === 'executing') return Math.min(55, 28 + Math.max(0, state.attempt - 1) * 4);
  if (state.phase === 'validating') return 62;
  if (state.phase === 'repairing') return Math.min(82, 68 + state.repair_rounds * 4 + state.diagnostic_rounds * 2);
  if (state.phase === 'failed' || state.phase === 'fallback') return 84;
  return 90;
}

export function summarizeAgentV2State(state: AgentV2State): AgentV2StateSummary {
  return {
    version: 1,
    status: state.status,
    phase: state.phase,
    business_stage: state.business_stage,
    attempt: state.attempt,
    repair_rounds: state.repair_rounds,
    max_repair_rounds: state.max_repair_rounds,
    diagnostic_rounds: state.diagnostic_rounds,
    max_diagnostic_rounds: state.max_diagnostic_rounds,
    degraded: state.degraded,
    fallback_reason: state.fallback_reason,
    issue_count: state.issues.length,
    issues: state.issues.slice(0, 5),
    resumed_count: state.resumed_count || 0,
    stages: state.stages.slice(-24).map((stage) => ({
      phase: stage.phase,
      label: stage.label,
      kind: stage.kind,
      status: stage.status,
      duration_ms: stage.duration_ms,
      attempts: stage.attempts,
      repairs: stage.repairs,
      diagnostics: stage.diagnostics,
      message: stage.message,
    })),
    logs_count: state.logs.length,
    updated_at: state.updated_at,
    error: state.error,
    error_code: state.error_code,
  };
}

// 按相邻两轮的阻塞问题及质量剩余量判断进展，每个业务阶段独立维护修复状态。
// 对齐桌面 piSubmissionPolicy.cjs：无问题直接接受；连续无进展先换策略，再做一轮最低目标修复，最后停止。
export function createAgentV2SubmissionPolicy(): {
  readonly attempts: number;
  inspect(report: AgentV2ValidationReport<unknown>): AgentV2SubmissionDecision;
} {
  let previous: { blocking: number; remaining: number } | null = null;
  let stalled = 0;
  let repairCount = 0;
  let minimumAttempted = false;

  return {
    get attempts() {
      return repairCount;
    },
    inspect(report: AgentV2ValidationReport<unknown>): AgentV2SubmissionDecision {
      const issues = report?.issues || [];
      const blocking = issues.filter((issue) => (issue.severity || 'blocking') === 'blocking');
      if (minimumAttempted) return blocking.length ? { action: 'stop' } : { action: 'accept' };
      if (!issues.length) return { action: 'accept' };

      const current = {
        blocking: blocking.length,
        remaining: report.progress ?? issues.filter((issue) => issue.severity === 'quality').length,
      };
      if (previous) {
        const improved = current.blocking < previous.blocking
          || (current.blocking === 0 && previous.blocking === 0 && current.remaining < previous.remaining);
        stalled = improved ? 0 : stalled + 1;
      }
      previous = current;

      if (stalled >= 2 && !blocking.length) return { action: 'accept' };
      const mode = stalled >= 2 ? 'minimum' : stalled === 1 ? 'change-strategy' : 'normal';
      if (mode === 'minimum') minimumAttempted = true;
      repairCount += 1;
      return { action: 'repair', mode, attempt: repairCount };
    },
  };
}

export const AGENT_V2_STAGE_LOOP_LIMIT = 2;

// 阶段续接空转判定：连续以相同阶段和相同校验问题重试且没有进展，判定为空转。
export function createAgentV2LoopGuard(limit = AGENT_V2_STAGE_LOOP_LIMIT): {
  inspect(input: { stage: string; prompt: string; userAnswered?: boolean }): AgentV2LoopGuardResult;
  restart(): void;
} {
  let lastKey: string | null = null;
  let repeats = 0;
  const safeLimit = Math.max(1, Math.floor(Number(limit) || AGENT_V2_STAGE_LOOP_LIMIT));
  return {
    inspect({ stage, prompt, userAnswered }) {
      const key = `${stage}\n${prompt}`;
      repeats = key === lastKey && !userAnswered ? repeats + 1 : 0;
      lastKey = key;
      return { stalled: repeats >= safeLimit, repeats };
    },
    restart() {
      repeats = 0;
    },
  };
}

function normalizeIssueList(value: unknown): AgentV2Issue[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((raw) => {
      const item = (raw || {}) as Record<string, unknown>;
      const message = String(item.message || '').trim();
      if (!message) return null;
      const severity = item.severity === 'quality' ? 'quality' : 'blocking';
      return {
        severity,
        message,
        ...(item.path ? { path: String(item.path) } : {}),
        ...(item.code ? { code: String(item.code) } : {}),
      } as AgentV2Issue;
    })
    .filter(Boolean) as AgentV2Issue[];
}

// 从磁盘检查点恢复时的宽松规范化；损坏到关键字段缺失则返回 null。
export function normalizeAgentV2State(raw: unknown): AgentV2State | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const projectId = Number(value.project_id);
  const taskType = String(value.task_type || '').trim();
  if (!Number.isInteger(projectId) || projectId <= 0 || !taskType) return null;
  const status = ['running', 'completed', 'failed', 'cancelled', 'interrupted'].includes(String(value.status))
    ? String(value.status) as AgentV2State['status']
    : 'failed';
  const phase = ['planning', 'executing', 'validating', 'repairing', 'completed', 'failed', 'fallback'].includes(String(value.phase))
    ? String(value.phase) as AgentV2Phase
    : 'planning';
  const now = nowIso();
  const stages = Array.isArray(value.stages)
    ? (value.stages as unknown[]).map((stageRaw) => {
      const stage = (stageRaw || {}) as Record<string, unknown>;
      return {
        phase: (['planning', 'executing', 'validating', 'repairing', 'completed', 'failed', 'fallback'].includes(String(stage.phase))
          ? String(stage.phase)
          : 'executing') as AgentV2Phase,
        label: String(stage.label || '阶段'),
        kind: (['plan', 'execute', 'validate', 'repair', 'diagnose', 'complete', 'fail'].includes(String(stage.kind))
          ? String(stage.kind)
          : 'execute') as AgentV2StageKind,
        status: (['running', 'success', 'error', 'cancelled'].includes(String(stage.status))
          ? String(stage.status)
          : 'success') as AgentV2StageStatus,
        started_at: String(stage.started_at || now),
        ...(stage.finished_at ? { finished_at: String(stage.finished_at) } : {}),
        ...(Number.isFinite(Number(stage.duration_ms)) ? { duration_ms: Number(stage.duration_ms) } : {}),
        attempts: Number(stage.attempts) || 0,
        repairs: Number(stage.repairs) || 0,
        diagnostics: Number(stage.diagnostics) || 0,
        ...(stage.message ? { message: String(stage.message) } : {}),
      } as AgentV2StageStat;
    })
    : [];
  const logs = Array.isArray(value.logs)
    ? value.logs.map((item) => String(item ?? '')).filter(Boolean).slice(-MAX_STATE_LOGS)
    : [];
  return {
    version: 1,
    project_id: projectId,
    task_type: taskType,
    task_id: String(value.task_id || ''),
    title: String(value.title || ''),
    status,
    phase,
    ...(value.business_stage ? { business_stage: String(value.business_stage) } : {}),
    created_at: String(value.created_at || now),
    updated_at: String(value.updated_at || now),
    ...(value.completed_at ? { completed_at: String(value.completed_at) } : {}),
    logs,
    stages,
    attempt: Math.max(0, Number(value.attempt) || 0),
    repair_rounds: Math.max(0, Number(value.repair_rounds) || 0),
    diagnostic_rounds: Math.max(0, Number(value.diagnostic_rounds) || 0),
    max_repair_rounds: normalizeRoundLimit(value.max_repair_rounds, 2),
    max_diagnostic_rounds: normalizeRoundLimit(value.max_diagnostic_rounds, 2),
    issues: normalizeIssueList(value.issues),
    ...(value.last_issue_signature ? { last_issue_signature: String(value.last_issue_signature) } : {}),
    stall_count: Math.max(0, Number(value.stall_count) || 0),
    degraded: Boolean(value.degraded),
    ...(value.fallback_reason ? { fallback_reason: String(value.fallback_reason) } : {}),
    ...(value.error ? { error: String(value.error) } : {}),
    ...(value.error_code ? { error_code: String(value.error_code) } : {}),
    resumed_count: Math.max(0, Number(value.resumed_count) || 0),
    resumable: Boolean(value.resumable),
  };
}
