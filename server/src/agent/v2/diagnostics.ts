// Agent V2 故障诊断：有限轮诊断 + 明确失败信息（移植桌面 piStallDiagnosis 的纯策略部分）。
// 诊断 Agent 为可选：不可用时直接返回 stop，由上层降级或给出明确错误。

import { isAgentBusyResult } from '../types';
import type { AgentService, AgentTaskFile } from '../types';
import type { AgentV2Diagnosis, AgentV2Issue, AgentV2State } from './types';

export const AGENT_V2_DIAGNOSED_FAILURE_CODE = 'AGENT_V2_DIAGNOSED_FAILURE';
const DIAGNOSIS_OUTPUT_FILE = '诊断结论.json';
const DIAGNOSIS_TIMEOUT_MS = 10 * 60 * 1000;

// 取消 / 暂停、模型通道不可用、余额不足、环境占用不启动诊断（与桌面 have short-circuit 集合同口径）。
const SHORT_CIRCUIT_CODES = new Set([
  'TASK_CANCELLED',
  'CONTENT_GENERATION_PAUSED',
  'AI_QUEUE_SCOPE_PAUSED',
  'AI_UPSTREAM_UNAVAILABLE',
  'AI_BALANCE_INSUFFICIENT',
  'OPENXML_ENVIRONMENT',
  'BID_TEMPLATE_IN_USE',
  'AGENT_DISCONNECTED',
  'AGENT_BUSY',
  'AGENT_UNAVAILABLE',
  'AGENT_STALLED_LOOP',
  AGENT_V2_DIAGNOSED_FAILURE_CODE,
]);

export const AGENT_V2_DIAGNOSIS_SCHEMA = {
  type: 'object',
  required: ['category', 'cause'],
  additionalProperties: true,
  properties: {
    category: { type: 'string', enum: ['retry', 'guide', 'stop'] },
    cause: { type: 'string', minLength: 1 },
    guidance: { type: 'string' },
    repair_summary: { type: 'string' },
    user_message: { type: 'string' },
  },
};

export interface AgentV2DiagnosisContext {
  projectId: number;
  taskId: string;
  taskType: string;
  title: string;
  stageLabel: string;
  businessStage?: string;
  error: unknown;
  issues: AgentV2Issue[];
  attempt: number;
  maxAttempts: number;
  state: AgentV2State;
  signal?: AbortSignal;
}

export type AgentV2DiagnosisRunner = (
  context: AgentV2DiagnosisContext,
) => Promise<AgentV2Diagnosis | { skipped: true }>;

export interface AgentV2DiagnosisOutcome {
  skipped?: boolean;
  action?: 'retry' | 'guide' | 'stop';
  diagnosis?: AgentV2Diagnosis;
  error?: Error;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error || '未知错误');
}

function codeOf(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code || '');
}

export function isAgentV2AbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  const code = codeOf(error);
  const message = messageOf(error);
  return (
    code === 'TASK_CANCELLED' ||
    code === 'ABORT_ERR' ||
    code === 'CONTENT_GENERATION_PAUSED' ||
    code === 'AI_QUEUE_SCOPE_PAUSED' ||
    (error as { name?: string } | null)?.name === 'AbortError' ||
    /请求已取消|任务已取消|已暂停|aborted/i.test(message)
  );
}

export function isAgentV2UnavailableError(error: unknown): boolean {
  const code = codeOf(error);
  if (['AGENT_BUSY', 'AGENT_UNAVAILABLE', 'AGENT_NOT_READY', 'AGENT_DISCONNECTED'].includes(code)) return true;
  const message = messageOf(error);
  return /Agent\s*(?:服务尚未初始化|服务启动失败|服务异常|未配置|不可用|正在处理其他任务|已断开|未就绪)|sidecar\s*(?:未启动|不可用|未就绪)|Pi Agent\s*服务(?:启动失败|不可用|异常)/i.test(message);
}

export function shouldSkipAgentV2Diagnosis(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!error) return true;
  if ((error as { diagnosed?: boolean }).diagnosed === true) return true;
  if ((error as { name?: string }).name === 'AbortError') return true;
  const code = codeOf(error);
  if (SHORT_CIRCUIT_CODES.has(code)) return true;
  if (isAgentV2UnavailableError(error)) return true;
  const status = Number((error as { status?: unknown; statusCode?: unknown }).status || (error as { statusCode?: unknown }).statusCode || 0);
  if (status === 402) return true;
  if (/insufficient_balance|余额不足|未配置.*模型|API\s*Key.*未配置|401\s*Unauthorized/i.test(messageOf(error))) return true;
  return false;
}

function parseJsonObject(raw: unknown): unknown {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('诊断结论为空');
  // 容忍 Markdown 代码块包裹。
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(candidate);
  } catch (error) {
    throw new Error(`诊断结论不是合法 JSON：${messageOf(error)}`);
  }
}

export function normalizeAgentV2Diagnosis(value: unknown): AgentV2Diagnosis {
  const raw = (typeof value === 'string' ? parseJsonObject(value) : value) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('诊断结论格式无效');
  const category = String(raw.category || '').trim();
  if (!['retry', 'guide', 'stop'].includes(category)) {
    throw new Error('诊断结论 category 只能是 retry、guide 或 stop');
  }
  const cause = String(raw.cause || '').trim();
  if (!cause) throw new Error('诊断结论缺少 cause');
  const guidance = String(raw.guidance || '').trim();
  const repairSummary = String(raw.repair_summary || '').trim();
  const userMessage = String(raw.user_message || '').trim();
  return {
    category: category as AgentV2Diagnosis['category'],
    cause,
    ...(guidance ? { guidance } : {}),
    ...(repairSummary ? { repair_summary: repairSummary } : {}),
    ...(userMessage ? { user_message: userMessage } : {}),
  };
}

export function createAgentV2DiagnosedError(
  userMessage: string,
  options: { cause?: unknown; diagnosis?: AgentV2Diagnosis | null; diagnosisFailed?: boolean } = {},
): Error {
  const message = String(userMessage || '').trim() || '当前步骤未能完成，请稍后重试或查看服务端日志。';
  const error = new Error(message) as Error & { code?: string; diagnosed?: boolean; diagnosis?: AgentV2Diagnosis; cause?: unknown; diagnosisFailed?: boolean };
  error.code = AGENT_V2_DIAGNOSED_FAILURE_CODE;
  error.diagnosed = true;
  if (options.diagnosis) error.diagnosis = options.diagnosis;
  if (options.diagnosisFailed) error.diagnosisFailed = true;
  if (options.cause) error.cause = options.cause;
  return error;
}

function buildDiagnosisFiles(context: AgentV2DiagnosisContext): AgentTaskFile[] {
  const error = context.error as { name?: string; code?: string; message?: string; stack?: string } | null;
  const scene = {
    title: context.title,
    task_type: context.taskType,
    task_id: context.taskId,
    stage: context.stageLabel,
    business_stage: context.businessStage || '',
    error: {
      name: error?.name || 'Error',
      code: error?.code || '',
      message: messageOf(context.error),
      stack: String(error?.stack || '').slice(0, 4000),
    },
    issues: context.issues,
    attempt: context.attempt,
    max_attempts: context.maxAttempts,
    repair_rounds: context.state.repair_rounds,
    max_repair_rounds: context.state.max_repair_rounds,
    diagnostic_rounds: context.state.diagnostic_rounds,
    recent_logs: context.state.logs.slice(-20),
  };
  return [
    { path: '故障现场.json', content: JSON.stringify(scene, null, 2) },
  ];
}

export function buildAgentV2DiagnosisPrompt(context: AgentV2DiagnosisContext): string {
  return [
    '你负责诊断一个已经失败的自动任务，只做分析，不要修改业务输出文件。',
    `任务：${context.title}`,
    `当前阶段：${context.stageLabel}${context.businessStage ? `（${context.businessStage}）` : ''}`,
    `第 ${context.attempt}/${context.maxAttempts} 次诊断。`,
    '请读取当前工作目录的 故障现场.json，判断失败原因并给出可执行的下一步。',
    `输出文件：${DIAGNOSIS_OUTPUT_FILE}，必须是纯 JSON，不要 Markdown 代码块。`,
    '字段：category（retry=可由原流程重试，guide=需要给原 Agent 更明确的处理说明，stop=无法自动恢复）；cause（原因）；guidance（给原 Agent 的具体说明，可空）；repair_summary（若已修复材料则说明，可空）；user_message（category=stop 时面向普通用户的中文说明，不要暴露内部文件名和错误码）。',
    '不要编造未发生的事实；只依据现场信息判断。',
  ].join('\n');
}

export async function runAgentV2DiagnosisWithAgent(
  agentService: AgentService | undefined,
  context: AgentV2DiagnosisContext,
): Promise<AgentV2Diagnosis> {
  if (!agentService?.runTask) {
    throw createAgentV2DiagnosedError('Agent 诊断服务不可用，无法自动诊断当前失败。', { cause: context.error, diagnosisFailed: true });
  }
  let validated: AgentV2Diagnosis | null = null;
  const result = await agentService.runTask({
    task_id: `${context.taskId || 'agent-v2'}-diagnosis-${context.attempt}`,
    title: `故障诊断：${context.title}`,
    prompt: buildAgentV2DiagnosisPrompt(context),
    output_file: DIAGNOSIS_OUTPUT_FILE,
    files: buildDiagnosisFiles(context),
    timeout_ms: DIAGNOSIS_TIMEOUT_MS,
    max_retries: 1,
    signal: context.signal,
    json_validation_schemas: { [DIAGNOSIS_OUTPUT_FILE]: AGENT_V2_DIAGNOSIS_SCHEMA },
    validateOutput: (candidate) => {
      validated = normalizeAgentV2Diagnosis(candidate?.output_content || candidate?.assistant_text || '');
      return validated;
    },
  });
  if (isAgentBusyResult(result)) {
    const error = new Error('Agent 正在处理其他任务，暂时无法执行自动诊断。') as Error & { code?: string };
    error.code = 'AGENT_BUSY';
    throw error;
  }
  const content = String(result?.output_content || result?.assistant_text || '').trim();
  const diagnosis = validated || (result?.validation_result ? normalizeAgentV2Diagnosis(result.validation_result) : normalizeAgentV2Diagnosis(content));
  return diagnosis;
}

export function buildAgentV2GuidancePrompt(diagnosis: AgentV2Diagnosis, basePrompt = ''): string {
  const lead = '程序检测到当前步骤连续受阻，已通过外部诊断分析现场。';
  const details = [
    `诊断原因：${diagnosis.cause}`,
    ...(diagnosis.repair_summary ? [`程序说明：${diagnosis.repair_summary}`] : []),
    ...(diagnosis.guidance ? [`处理说明：${diagnosis.guidance}`] : []),
    '请按上述结论继续完成本阶段，保留已完成的内容，并由程序按原标准验收。',
  ];
  return [lead, details.join('\n'), basePrompt ? `本阶段要求：\n${basePrompt}` : ''].filter(Boolean).join('\n\n');
}

export async function diagnoseAgentV2Failure(input: {
  projectId: number;
  taskId: string;
  taskType: string;
  title: string;
  stageLabel: string;
  businessStage?: string;
  error: unknown;
  issues: AgentV2Issue[];
  attempt: number;
  maxAttempts: number;
  state: AgentV2State;
  signal?: AbortSignal;
  runDiagnosis?: AgentV2DiagnosisRunner;
  notify?: (message: string) => void;
}): Promise<AgentV2DiagnosisOutcome> {
  if (shouldSkipAgentV2Diagnosis(input.error, input.signal)) return { skipped: true };
  if (input.attempt > input.maxAttempts) {
    const done = input.attempt - 1;
    return {
      action: 'stop',
      error: createAgentV2DiagnosedError(
        `「${input.title}」在“${input.stageLabel}”已进行 ${done} 次自动诊断，仍未通过验收，当前步骤已停止。请查看运行日志或稍后重试。`,
        { cause: input.error, diagnosisFailed: true },
      ),
    };
  }
  if (!input.runDiagnosis) {
    return {
      action: 'stop',
      error: createAgentV2DiagnosedError(
        `「${input.title}」在“${input.stageLabel}”执行失败，且当前未配置诊断服务，无法自动恢复。`,
        { cause: input.error, diagnosisFailed: true },
      ),
    };
  }
  input.notify?.(`「${input.title}」在“${input.stageLabel}”遇到异常，正在自动诊断原因（第 ${input.attempt}/${input.maxAttempts} 次）`);
  let diagnosis: AgentV2Diagnosis;
  try {
    const outcome = await input.runDiagnosis({
      projectId: input.projectId,
      taskId: input.taskId,
      taskType: input.taskType,
      title: input.title,
      stageLabel: input.stageLabel,
      businessStage: input.businessStage,
      error: input.error,
      issues: input.issues,
      attempt: input.attempt,
      maxAttempts: input.maxAttempts,
      state: input.state,
      signal: input.signal,
    });
    if ('skipped' in outcome && outcome.skipped) return { skipped: true };
    diagnosis = normalizeAgentV2Diagnosis(outcome);
  } catch (diagnosisError) {
    if (isAgentV2AbortError(diagnosisError, input.signal)) throw diagnosisError;
    return {
      action: 'stop',
      error: createAgentV2DiagnosedError(
        `「${input.title}」在“${input.stageLabel}”未能完成，自动诊断也未能完成，当前步骤已停止。请查看运行日志或稍后重试。`,
        { cause: input.error, diagnosisFailed: true },
      ),
    };
  }
  if (diagnosis.category === 'retry' || diagnosis.category === 'guide') {
    input.notify?.(`诊断完成：${diagnosis.cause}。${diagnosis.guidance ? `已生成处理说明，准备继续执行。` : '准备继续执行。'}`);
    return { action: diagnosis.category, diagnosis };
  }
  return {
    action: 'stop',
    diagnosis,
    error: createAgentV2DiagnosedError(diagnosis.user_message || `「${input.title}」在“${input.stageLabel}”经过自动诊断后确认无法继续：${diagnosis.cause}`, {
      cause: input.error,
      diagnosis,
    }),
  };
}
