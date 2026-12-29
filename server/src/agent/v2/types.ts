// Agent V2 类型契约：多阶段状态机、校验/修复、诊断与检查点。
// 纯 Web 适配层，不依赖 Electron / 桌面 app 对象；供 outline / global facts 等任务 runner 复用。

export type AgentV2Phase = 'planning' | 'executing' | 'validating' | 'repairing' | 'completed' | 'failed' | 'fallback';
export type AgentV2Status = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export type AgentV2StageStatus = 'running' | 'success' | 'error' | 'cancelled';
export type AgentV2StageKind = 'plan' | 'execute' | 'validate' | 'repair' | 'diagnose' | 'complete' | 'fail';

export type AgentV2IssueSeverity = 'blocking' | 'quality';

export interface AgentV2Issue {
  severity?: AgentV2IssueSeverity;
  message: string;
  path?: string;
  code?: string;
}

export interface AgentV2StageStat {
  phase: AgentV2Phase;
  label: string;
  kind: AgentV2StageKind;
  status: AgentV2StageStatus;
  started_at: string;
  finished_at?: string;
  duration_ms?: number;
  /** 本阶段发起的执行次数（只有 execute 阶段为 1）。 */
  attempts: number;
  /** 本阶段发起的修复次数（只有 repair 阶段为 1）。 */
  repairs: number;
  /** 本阶段发起的诊断次数（只有 diagnose 阶段为 1）。 */
  diagnostics: number;
  message?: string;
}

export interface AgentV2State {
  version: 1;
  project_id: number;
  task_type: string;
  task_id: string;
  title: string;
  status: AgentV2Status;
  phase: AgentV2Phase;
  business_stage?: string;
  created_at: string;
  updated_at: string;
  completed_at?: string;
  logs: string[];
  stages: AgentV2StageStat[];
  /** 执行次数（初始执行 + 诊断后重试）。 */
  attempt: number;
  repair_rounds: number;
  diagnostic_rounds: number;
  max_repair_rounds: number;
  max_diagnostic_rounds: number;
  issues: AgentV2Issue[];
  last_issue_signature?: string;
  stall_count: number;
  degraded: boolean;
  fallback_reason?: string;
  error?: string;
  error_code?: string;
  resumed_count: number;
  resumable: boolean;
}

/** 写入任务 stats.agent_v2 的精简摘要，兼容现有 SSE / 页面状态。 */
export interface AgentV2StateSummary {
  version: 1;
  status: AgentV2Status;
  phase: AgentV2Phase;
  business_stage?: string;
  attempt: number;
  repair_rounds: number;
  max_repair_rounds: number;
  diagnostic_rounds: number;
  max_diagnostic_rounds: number;
  degraded: boolean;
  fallback_reason?: string;
  issue_count: number;
  issues: AgentV2Issue[];
  resumed_count: number;
  stages: Array<Pick<AgentV2StageStat, 'phase' | 'label' | 'kind' | 'status' | 'duration_ms' | 'attempts' | 'repairs' | 'diagnostics' | 'message'>>;
  logs_count: number;
  updated_at: string;
  error?: string;
  error_code?: string;
}

export interface AgentV2StateStore {
  load(projectId: number, taskType: string): AgentV2State | null;
  save(state: AgentV2State): void;
  remove(projectId: number, taskType: string): void;
}

export interface AgentV2ValidationReport<T> {
  value?: T;
  issues?: AgentV2Issue[];
  /** 质量剩余量，用于判断修复是否取得进展（对齐桌面 submission policy）。 */
  progress?: number;
  minimumGoal?: string;
}

export type AgentV2SubmissionDecision =
  | { action: 'accept' }
  | { action: 'stop' }
  | { action: 'repair'; mode: 'normal' | 'change-strategy' | 'minimum'; attempt: number };

export interface AgentV2Diagnosis {
  category: 'retry' | 'guide' | 'stop';
  cause: string;
  guidance?: string;
  repair_summary?: string;
  user_message?: string;
}

export interface AgentV2LoopGuardResult {
  stalled: boolean;
  repeats: number;
}
