// Agent V2 通用执行器：规划 → 执行 → 校验 →（修复 / 诊断，有限轮）→ 完成 / 失败 / 降级。
// 负责阶段状态、日志、阶段统计、检查点持久化、取消与诊断；业务输出由调用方通过 execute/validate/repair 注入。

import type { AgentService } from '../types';
import {
  diagnoseAgentV2Failure,
  buildAgentV2GuidancePrompt,
  createAgentV2DiagnosedError,
  isAgentV2AbortError,
  isAgentV2UnavailableError,
  runAgentV2DiagnosisWithAgent,
  shouldSkipAgentV2Diagnosis,
  type AgentV2DiagnosisContext,
  type AgentV2DiagnosisOutcome,
} from './diagnostics';
import {
  agentV2IssueSignature,
  appendAgentV2Log,
  beginAgentV2Stage,
  createAgentV2LoopGuard,
  createAgentV2State,
  createAgentV2SubmissionPolicy,
  endAgentV2Stage,
  markAgentV2Cancelled,
  markAgentV2Completed,
  markAgentV2Degraded,
  markAgentV2Failed,
  markAgentV2Resumed,
  setAgentV2Issues,
} from './stateMachine';
import { createAgentV2StateStore } from './stateStore';
import type {
  AgentV2Issue,
  AgentV2Phase,
  AgentV2State,
  AgentV2StateStore,
  AgentV2ValidationReport,
} from './types';

export type AgentV2FallbackReason =
  | 'agent_unavailable'
  | 'agent_error'
  | 'validation_failed'
  | 'diagnosis_failed'
  | 'max_repair_rounds'
  | 'max_diagnostic_rounds';

export interface AgentV2ExecuteInput<T = unknown> {
  state: AgentV2State;
  signal?: AbortSignal;
  attempt: number;
  repairIssues: AgentV2Issue[];
  guidance?: string;
  businessStage?: string;
  resumed: boolean;
  value?: T;
  repairMode?: 'normal' | 'change-strategy' | 'minimum';
}

export interface AgentV2ExecutionResult<T> {
  value: T;
  businessStage?: string;
  issues?: AgentV2Issue[];
}

export interface AgentV2TaskOptions<T> {
  agentService?: AgentService;
  projectId: number;
  taskType: string;
  taskId: string;
  title: string;
  signal?: AbortSignal;
  /** 传 null 关闭检查点持久化（仅内存状态机）；省略时落到默认数据目录。 */
  store?: AgentV2StateStore | null;
  /** 默认 true：发现同项目同任务类型的未完成检查点时自动续跑；false 强制新开始。 */
  resume?: boolean;
  maxRepairRounds?: number;
  maxDiagnosticRounds?: number;
  stallLimit?: number;
  execute: (input: AgentV2ExecuteInput<T>) => Promise<AgentV2ExecutionResult<T>>;
  validate?: (value: T, input: AgentV2ExecuteInput<T>) => AgentV2ValidationReport<T> | Promise<AgentV2ValidationReport<T>>;
  repair?: (input: AgentV2ExecuteInput<T> & { value: T }) => Promise<AgentV2ExecutionResult<T>>;
  diagnose?: (context: AgentV2DiagnosisContext) => Promise<import('./types').AgentV2Diagnosis | { skipped: true }>;
  /** 旧流程降级：Agent 不可用 / 执行或校验最终失败时调用；取消不会触发降级。 */
  fallback?: (input: { error: Error; state: AgentV2State; reason: AgentV2FallbackReason }) => Promise<T>;
  onState?: (state: AgentV2State) => void | Promise<void>;
  onLog?: (message: string, state: AgentV2State) => void | Promise<void>;
  logLimit?: number;
}

export interface AgentV2TaskResult<T> {
  value: T;
  state: AgentV2State;
  degraded: boolean;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error ?? '未知错误'));
}

function compactText(value: unknown, maxLength = 240): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function summarizeIssues(issues: AgentV2Issue[], maxLength = 400): string {
  return compactText((issues || []).map((issue) => issue.message).join('；'), maxLength);
}

function fallbackReasonLabel(reason: AgentV2FallbackReason): string {
  switch (reason) {
    case 'agent_unavailable': return 'Agent 不可用';
    case 'agent_error': return 'Agent 执行异常';
    case 'validation_failed': return '输出校验未通过';
    case 'diagnosis_failed': return '诊断未能恢复';
    case 'max_repair_rounds': return '达到最大修复轮次';
    case 'max_diagnostic_rounds': return '达到最大诊断轮次';
    default: return reason;
  }
}

function phaseLabel(phase: AgentV2Phase): string {
  switch (phase) {
    case 'planning': return '规划';
    case 'executing': return '执行';
    case 'validating': return '校验';
    case 'repairing': return '修复';
    case 'completed': return '完成';
    case 'failed': return '失败';
    case 'fallback': return '降级';
    default: return phase;
  }
}

function createAbortError(signal?: AbortSignal, fallback?: unknown): Error {
  const signalReason = signal?.aborted ? signal.reason : undefined;
  const candidate = signalReason ?? fallback;
  if (candidate instanceof Error) {
    if ((candidate as { code?: string }).code) return candidate;
    const error = new Error(candidate.message || '任务已取消');
    error.name = candidate.name || 'AbortError';
    (error as { code?: string }).code = 'TASK_CANCELLED';
    return error;
  }
  const error = new Error(candidate ? String(candidate) : '任务已取消');
  (error as { code?: string }).code = 'TASK_CANCELLED';
  return error;
}

export async function runAgentV2Task<T>(options: AgentV2TaskOptions<T>): Promise<AgentV2TaskResult<T>> {
  const store = options.store === undefined ? createAgentV2StateStore() : options.store;
  let state: AgentV2State | null = null;
  let resumed = false;
  let resumeNote = '';

  if (store && options.resume !== false) {
    try {
      const existing = store.load(options.projectId, options.taskType);
      if (
        existing
        && existing.project_id === options.projectId
        && existing.task_type === options.taskType
        && (existing.status === 'interrupted' || existing.status === 'running')
        && existing.resumable !== false
      ) {
        state = markAgentV2Resumed(existing, options.taskId);
        resumed = true;
      }
    } catch (error) {
      resumeNote = `读取 Agent V2 检查点失败，将重新开始：${compactText(asError(error).message, 200)}`;
    }
  }

  if (!state) {
    state = createAgentV2State({
      projectId: options.projectId,
      taskType: options.taskType,
      taskId: options.taskId,
      title: options.title,
      maxRepairRounds: options.maxRepairRounds,
      maxDiagnosticRounds: options.maxDiagnosticRounds,
    });
  } else {
    state = {
      ...state,
      title: options.title || state.title,
      max_repair_rounds: options.maxRepairRounds ?? state.max_repair_rounds,
      max_diagnostic_rounds: options.maxDiagnosticRounds ?? state.max_diagnostic_rounds,
    };
  }

  const logLimit = options.logLimit ?? 500;

  const current = (): AgentV2State => state as AgentV2State;

  const apply = async (next: AgentV2State, logMessage?: string): Promise<AgentV2State> => {
    let value = next;
    if (logMessage) value = appendAgentV2Log(value, logMessage, logLimit);
    state = value;
    if (store) {
      try {
        store.save(value);
      } catch (error) {
        state = appendAgentV2Log(value, `Agent V2 检查点保存失败：${compactText(asError(error).message, 200)}`, logLimit);
      }
    }
    await options.onState?.(current());
    if (logMessage) await options.onLog?.(logMessage, current());
    return current();
  };

  const diagnoseRunner = options.diagnose
    || (options.agentService
      ? (context: AgentV2DiagnosisContext) => runAgentV2DiagnosisWithAgent(options.agentService, context)
      : undefined);

  let value: T | undefined;
  let hasValue = false;
  let issues: AgentV2Issue[] = state.issues.slice();
  let pendingExecution = true;
  let guidance: string | undefined;
  let submissionPolicy = createAgentV2SubmissionPolicy();
  const loopGuard = createAgentV2LoopGuard(options.stallLimit);

  const handleFailure = async (
    error: unknown,
    stageLabel: string,
    failureIssues: AgentV2Issue[],
    fallbackReason: AgentV2FallbackReason,
  ): Promise<{ kind: 'retry'; guidance: string } | { kind: 'stop'; error: Error; reason: AgentV2FallbackReason }> => {
    if (isAgentV2AbortError(error, options.signal)) throw createAbortError(options.signal, error);
    const errorObject = asError(error);
    if (isAgentV2UnavailableError(errorObject)) {
      return { kind: 'stop', error: errorObject, reason: 'agent_unavailable' };
    }
    if (!diagnoseRunner || shouldSkipAgentV2Diagnosis(errorObject, options.signal)) {
      return { kind: 'stop', error: errorObject, reason: fallbackReason };
    }
    if (state!.diagnostic_rounds >= state!.max_diagnostic_rounds) {
      const errorExhausted = createAgentV2DiagnosedError(
        `「${options.title}」在“${stageLabel}”已进行 ${state!.diagnostic_rounds} 次自动诊断，仍未通过验收，当前步骤已停止。最后问题：${summarizeIssues(failureIssues)}`,
        { cause: errorObject, diagnosisFailed: true },
      );
      return { kind: 'stop', error: errorExhausted, reason: 'max_diagnostic_rounds' };
    }

    const nextAttempt = state!.diagnostic_rounds + 1;
    await apply(
      beginAgentV2Stage(state!, 'repairing', 'diagnose'),
      `阶段 4/4：诊断（第 ${nextAttempt}/${state!.max_diagnostic_rounds} 次）：${compactText(errorObject.message, 160)}`,
    );
    let outcome: AgentV2DiagnosisOutcome;
    try {
      outcome = await diagnoseAgentV2Failure({
        projectId: options.projectId,
        taskId: options.taskId,
        taskType: options.taskType,
        title: options.title,
        stageLabel,
        businessStage: state!.business_stage,
        error: errorObject,
        issues: failureIssues,
        attempt: nextAttempt,
        maxAttempts: state!.max_diagnostic_rounds,
        state: current(),
        signal: options.signal,
        runDiagnosis: diagnoseRunner,
      });
    } catch (diagnosisError) {
      if (isAgentV2AbortError(diagnosisError, options.signal)) throw createAbortError(options.signal, diagnosisError);
      outcome = {
        action: 'stop',
        error: createAgentV2DiagnosedError(
          `「${options.title}」在“${stageLabel}”未能完成，自动诊断也未能完成，当前步骤已停止。请查看运行日志或稍后重试。`,
          { cause: errorObject, diagnosisFailed: true },
        ),
      };
    }
    if (outcome.skipped) {
      await apply(endAgentV2Stage(state!, 'error'), '诊断条件不满足，跳过自动诊断。');
      return { kind: 'stop', error: errorObject, reason: fallbackReason };
    }
    if (outcome.action === 'stop' || !outcome.diagnosis) {
      const finalError = outcome.error || createAgentV2DiagnosedError(
        `「${options.title}」在“${stageLabel}”自动诊断未能恢复。`,
        { cause: errorObject, diagnosisFailed: true },
      );
      await apply(endAgentV2Stage(state!, 'error'), `诊断结论：无法自动恢复。${compactText(finalError.message, 200)}`);
      return { kind: 'stop', error: finalError, reason: 'diagnosis_failed' };
    }
    const diagnosis = outcome.diagnosis;
    await apply(
      endAgentV2Stage(state!, 'success'),
      `诊断完成：${diagnosis.cause}。将按诊断说明继续执行（第 ${nextAttempt}/${state!.max_diagnostic_rounds} 次）。`,
    );
    submissionPolicy = createAgentV2SubmissionPolicy();
    loopGuard.restart();
    return { kind: 'retry', guidance: buildAgentV2GuidancePrompt(diagnosis, guidance || '') };
  };

  const finishWithFallback = async (error: Error, reason: AgentV2FallbackReason): Promise<AgentV2TaskResult<T>> => {
    if (options.signal?.aborted) throw createAbortError(options.signal, error);
    if (!options.fallback) {
      state = markAgentV2Failed(state!, error, (error as { code?: string }).code);
      await apply(state!);
      throw error;
    }
    await apply(
      beginAgentV2Stage(state!, 'fallback', 'complete'),
      `Agent V2 未通过（${fallbackReasonLabel(reason)}），准备降级到旧流程：${compactText(error.message, 240)}`,
    );
    try {
      const fallbackValue = await options.fallback({ error, state: current(), reason });
      state = markAgentV2Degraded(state!, reason);
      await apply(endAgentV2Stage(state!, 'success'), `已降级到旧流程完成（${fallbackReasonLabel(reason)}）。`);
      return { value: fallbackValue, state: current(), degraded: true };
    } catch (fallbackError) {
      if (isAgentV2AbortError(fallbackError, options.signal)) throw createAbortError(options.signal, fallbackError);
      const fallbackObject = asError(fallbackError);
      const combined = new Error(
        `Agent V2 未通过：${compactText(error.message, 300)}；旧流程降级同样失败：${fallbackObject.message}`,
      ) as Error & { code?: string; cause?: unknown };
      combined.code = (fallbackObject as { code?: string }).code;
      combined.cause = fallbackObject;
      state = markAgentV2Failed(state!, combined, combined.code);
      await apply(state!);
      throw combined;
    }
  };

  try {
    const startupLog = [
      resumeNote,
      resumed
        ? `检测到上次未完成的 Agent V2 检查点，从“${phaseLabel(state.phase)}”恢复（已执行 ${state.attempt} 次、修复 ${state.repair_rounds} 轮、诊断 ${state.diagnostic_rounds} 次）。`
        : `Agent V2 任务开始：${options.title}`,
    ].filter(Boolean).join(' ');
    await apply(beginAgentV2Stage(state, 'planning', 'plan'), startupLog);
    await apply(
      endAgentV2Stage(state, 'success'),
      `规划完成：最多 ${state.max_repair_rounds} 轮修复、${state.max_diagnostic_rounds} 次诊断。`,
    );

    while (true) {
      if (options.signal?.aborted) throw createAbortError(options.signal);

      if (pendingExecution) {
        const attemptNo = state.attempt + 1;
        await apply(
          beginAgentV2Stage(state, 'executing', 'execute'),
          `阶段 2/4：执行（第 ${attemptNo} 次）${guidance ? '，已带入诊断说明' : ''}`,
        );
        try {
          const result = await options.execute({
            state: current(),
            signal: options.signal,
            attempt: state.attempt,
            repairIssues: issues,
            guidance,
            businessStage: state.business_stage,
            resumed,
          });
          if (options.signal?.aborted) throw createAbortError(options.signal);
          value = result.value;
          hasValue = true;
          if (result.businessStage) state = { ...state, business_stage: result.businessStage };
          if (result.issues?.length) issues = result.issues;
          pendingExecution = false;
          guidance = undefined;
          await apply(endAgentV2Stage(state, 'success'), `执行完成${result.businessStage ? `：${result.businessStage}` : ''}。`);
        } catch (error) {
          if (isAgentV2AbortError(error, options.signal)) throw createAbortError(options.signal, error);
          await apply(endAgentV2Stage(state, 'error'), `执行失败：${compactText(asError(error).message, 240)}`);
          const failure = await handleFailure(error, '执行', issues, 'agent_error');
          if (failure.kind === 'retry') {
            pendingExecution = true;
            issues = [];
            guidance = failure.guidance;
            continue;
          }
          return await finishWithFallback(failure.error, failure.reason);
        }
      }

      if (!hasValue) throw new Error('Agent V2 未产生可校验结果');

      await apply(beginAgentV2Stage(state, 'validating', 'validate'), '阶段 3/4：校验输出。');
      let report: AgentV2ValidationReport<T>;
      try {
        report = options.validate
          ? await options.validate(value as T, {
            state: current(),
            signal: options.signal,
            attempt: state.attempt,
            repairIssues: issues,
            guidance,
            businessStage: state.business_stage,
            resumed,
          })
          : {};
      } catch (error) {
        if (isAgentV2AbortError(error, options.signal)) throw createAbortError(options.signal, error);
        report = { issues: [{ severity: 'blocking', message: asError(error).message || '输出校验异常' }] };
      }
      if (options.signal?.aborted) throw createAbortError(options.signal);
      if (report.value !== undefined) {
        value = report.value;
        hasValue = true;
      }
      issues = report.issues || [];
      state = setAgentV2Issues(state, issues);
      const blockingCount = issues.filter((issue) => (issue.severity || 'blocking') === 'blocking').length;

      if (!issues.length) {
        await apply(endAgentV2Stage(state, 'success'), '校验通过。');
        await apply(beginAgentV2Stage(state, 'completed', 'complete'), '阶段完成：所有输出通过校验。');
        state = markAgentV2Completed(state);
        await apply(endAgentV2Stage(state, 'success'));
        return { value: value as T, state: current(), degraded: false };
      }

      await apply(
        endAgentV2Stage(state, 'error'),
        `校验未通过：${blockingCount} 项阻塞、${issues.length - blockingCount} 项质量问题；${summarizeIssues(issues, 260)}`,
      );

      const signature = agentV2IssueSignature(issues);
      const loop = loopGuard.inspect({ stage: 'validation', prompt: signature });
      state = { ...state, last_issue_signature: signature, stall_count: loop.repeats };
      const decision = submissionPolicy.inspect({ issues, progress: report.progress, minimumGoal: report.minimumGoal });

      if (decision.action === 'accept') {
        const accepted = issues.filter((issue) => issue.severity === 'quality');
        state = setAgentV2Issues(state, accepted);
        await apply(
          beginAgentV2Stage(state, 'completed', 'complete'),
          `仍有 ${accepted.length} 项质量问题，按策略接受当前结果继续。`,
        );
        state = markAgentV2Completed(state);
        await apply(endAgentV2Stage(state, 'success'));
        return { value: value as T, state: current(), degraded: false };
      }

      if (state.repair_rounds >= state.max_repair_rounds) {
        const maxRoundsError = new Error(
          `输出校验未通过，已达到最大修复轮次（${state.max_repair_rounds}）。最后问题：${summarizeIssues(issues)}`,
        ) as Error & { code?: string };
        maxRoundsError.code = 'AGENT_V2_MAX_REPAIR_ROUNDS';
        const failure = await handleFailure(maxRoundsError, '校验', issues, 'max_repair_rounds');
        if (failure.kind === 'stop') return await finishWithFallback(failure.error, failure.reason);
        return await finishWithFallback(maxRoundsError, 'max_repair_rounds');
      }

      if (loop.stalled || decision.action === 'stop') {
        const reasonText = loop.stalled
          ? `连续 ${loop.repeats + 1} 轮校验得到相同问题，判定为空转`
          : '连续修复未取得进展';
        const stalledError = new Error(
          `输出校验未通过：${reasonText}。${summarizeIssues(issues)}`,
        ) as Error & { code?: string };
        stalledError.code = 'AGENT_V2_VALIDATION_STALLED';
        const failure = await handleFailure(stalledError, '校验', issues, 'validation_failed');
        if (failure.kind === 'stop') return await finishWithFallback(failure.error, failure.reason);
        guidance = failure.guidance;
      }

      const repairMode = decision.action === 'repair' ? decision.mode : 'change-strategy';
      await apply(
        beginAgentV2Stage(state, 'repairing', 'repair'),
        `阶段 4/4：修复（第 ${state.repair_rounds + 1}/${state.max_repair_rounds} 轮${repairMode === 'normal' ? '' : `，${repairMode === 'minimum' ? '仅修阻塞问题' : '更换策略'}`}）。`,
      );
      try {
        const repairInput: AgentV2ExecuteInput<T> & { value: T } = {
          state: current(),
          signal: options.signal,
          attempt: state.attempt,
          repairIssues: issues,
          guidance,
          businessStage: state.business_stage,
          resumed,
          value: value as T,
          repairMode,
        };
        const repaired = options.repair
          ? await options.repair(repairInput)
          : await options.execute({
            state: repairInput.state,
            signal: options.signal,
            attempt: state.attempt,
            repairIssues: issues,
            guidance,
            businessStage: state.business_stage,
            resumed,
          });
        if (options.signal?.aborted) throw createAbortError(options.signal);
        value = repaired.value;
        hasValue = true;
        if (repaired.businessStage) state = { ...state, business_stage: repaired.businessStage };
        guidance = undefined;
        await apply(endAgentV2Stage(state, 'success'), '修复完成，重新校验。');
      } catch (error) {
        if (isAgentV2AbortError(error, options.signal)) throw createAbortError(options.signal, error);
        await apply(endAgentV2Stage(state, 'error'), `修复执行失败：${compactText(asError(error).message, 240)}`);
        const failure = await handleFailure(error, '修复', issues, 'agent_error');
        if (failure.kind === 'retry') {
          pendingExecution = true;
          issues = [];
          guidance = failure.guidance;
          continue;
        }
        return await finishWithFallback(failure.error, failure.reason);
      }
    }
  } catch (error) {
    if (isAgentV2AbortError(error, options.signal)) {
      const abortError = createAbortError(options.signal, error);
      state = markAgentV2Cancelled(state!, abortError);
      try {
        await apply(state);
      } catch {
        /* 取消时状态写盘失败不覆盖原始取消错误 */
      }
      throw abortError;
    }
    throw error;
  }
}
