// Pi V1 任务循环：阶段续跑、执行重试、提交修复策略与空转/失败诊断。
// 纯编排模块（不直接依赖 Pi SDK），由 piRuntimeService 注入 Session 与文件/子任务能力，
// 对应桌面 electron/services/pi/piRuntimeService.cjs 中 executeTask 的 while 循环部分。
import type {
  AgentActivityEvent,
  AgentRetryAttempt,
  AgentRunTaskPayload,
  AgentRunTaskResult,
  AgentTaskCandidate,
  AgentTaskContinuation,
  AgentTaskFile,
  AgentTaskWorkflowMeta,
  AgentValidationIssue,
  AgentValidationReport,
} from '../types';
import { buildSubmissionRepairPrompt, createSubmissionPolicy, type PiSubmissionPolicy } from './piSubmissionPolicy';
import { createStageLoopGuard } from './piStageLoopGuard';
import {
  STALL_DIAGNOSIS_LIMIT,
  buildGuidancePrompt,
  diagnoseFailure,
  extractSessionRecord,
  resolveStall,
  runDiagnosisTask,
  shouldSkipDiagnosis,
  type DiagnosisError,
  type DiagnosisOutcome,
  type EditableBackups,
} from './piStallDiagnosis';

export interface PiTaskLoopSession {
  sessionId?: string;
  sessionFile?: string;
  messages?: Array<Record<string, unknown>>;
  sessionManager?: {
    getLeafId?: () => string | null | undefined;
    getBranch?: () => unknown;
  };
  prompt(text: string, options?: { expandPromptTemplates?: boolean }): Promise<unknown>;
  compact?(instructions?: string): Promise<unknown>;
}

export interface PiTaskLoopHost {
  payload: AgentRunTaskPayload;
  session: PiTaskLoopSession;
  taskId: string;
  title: string;
  outputFile: string;
  workspaceDir: string;
  prompt: string;
  stageIndex?: number;
  workflowStage: string;
  maxRetries: number;
  summaryEnabled: boolean;
  retryAttempts: AgentRetryAttempt[];
  signal: AbortSignal;
  readOutput(): { path: string; content: string };
  restoreBaseline(): string[];
  emit(event: AgentActivityEvent): void;
  getAssistantError(messages?: Array<Record<string, unknown>>): string | null;
  getAssistantErrorDetails?(messages?: Array<Record<string, unknown>>): unknown;
  extractAssistantText(messages?: Array<Record<string, unknown>>): string;
  readFile(filePath: string): string | Promise<string>;
  writeFiles(files: AgentTaskFile[]): Promise<void>;
  prepareOutputFiles?(files?: string[]): Promise<void>;
  setStage(index: number, stage: string): void;
  markPrompted?(stage: string): void;
  beforePrompt?(): void;
  getUserQuestionAnswers(): Array<Record<string, unknown>>;
  runChildTask(payload: AgentRunTaskPayload): Promise<AgentRunTaskResult>;
  runStageCompaction?(targetStage: string, options: AgentTaskContinuation): Promise<void>;
  baseline?: unknown;
  sourceDir?: string;
  stateFile?: string;
}

export interface PiTaskLoopResult {
  output: { path: string; content: string };
  assistantText: string;
  validationResult: unknown;
  acceptedSubmissionIssues: Array<{ stage: string; issues: AgentValidationIssue[] }>;
  retryCount: number;
  retryAttempts: AgentRetryAttempt[];
  finalStage: string;
  finalStageIndex: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function compactText(value: unknown, maxLength = 300): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function compactErrorText(error: unknown, maxLength = 1200): string {
  const err = error as { message?: string; cause?: { message?: string; code?: string } } | null;
  const lines = [err?.message || String(error ?? '未知错误'), err?.cause?.message || err?.cause?.code || ''].filter(Boolean);
  const text = lines.join('\n').trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function normalizeValidationReport(raw: unknown): AgentValidationReport & { issues: AgentValidationIssue[] } {
  if (raw && typeof raw === 'object' && Array.isArray((raw as AgentValidationReport).issues)) {
    return raw as AgentValidationReport & { issues: AgentValidationIssue[] };
  }
  return { value: raw, issues: [] };
}

async function resolveDiagnosisPaths(
  source: AgentRunTaskPayload['diagnosis_editable_files'] | AgentRunTaskPayload['diagnosis_readonly_paths'],
  error: unknown,
): Promise<string[]> {
  const value = typeof source === 'function' ? await source(error) : source;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : [];
}

function defaultExecutionRetryPrompt(input: { outputFile: string; attempt: number; maxRetries: number; error: unknown }): string {
  return `上一轮 Agent 执行没有通过程序校验或执行过程中失败。

失败信息：
${compactErrorText(input.error, 800)}

请继续使用当前会话和当前工作区已有文件，不要重新开始任务，不要清空工作区。
请先检查 ${input.outputFile} 和必要的输入文件，定位失败原因，只做必要修复。
修复后仍然把最终结果写入 ${input.outputFile}。

这是第 ${input.attempt}/${input.maxRetries} 次自动修复机会。`;
}

export async function runPiTaskLoop(host: PiTaskLoopHost): Promise<PiTaskLoopResult> {
  const payload = host.payload || {};
  const sessionManager = host.session.sessionManager;
  const acceptedSubmissionIssues: Array<{ stage: string; issues: AgentValidationIssue[] }> = [];
  const retryAttempts = host.retryAttempts;

  let stageIndex = Number.isFinite(Number(host.stageIndex))
    ? Number(host.stageIndex)
    : Number(payload.initial_stage_index || 0);
  let workflowStage = host.workflowStage || payload.initial_stage || 'running';
  let stagePrompt = host.prompt;
  let stageStartEntryId = sessionManager?.getLeafId?.() ?? null;
  let submission: PiSubmissionPolicy = createSubmissionPolicy();
  const stageLoop = createStageLoopGuard();
  // 诊断记录只在本次运行内有效；用户继续任务时重新计数，换阶段时诊断次数归零。
  let stallDiagnoses: any[] = [];
  let pendingRepairBackups: EditableBackups | null = null;
  let assistantText = '';
  let validationResult: unknown = null;

  const getUserAnswers = (): Array<Record<string, unknown>> => {
    const answers = host.getUserQuestionAnswers();
    return Array.isArray(answers) ? answers.map((item) => ({ ...item })) : [];
  };

  const createWorkflowMeta = (extra: Record<string, unknown> = {}): AgentTaskWorkflowMeta => ({
    stage: stageIndex,
    workflow_stage: workflowStage,
    task_id: host.taskId,
    title: host.title,
    output_file: host.outputFile,
    workspace_dir: host.workspaceDir,
    session_id: String(host.session.sessionId || ''),
    signal: host.signal,
    onActivity: (event) => host.emit(event),
    user_question_answers: getUserAnswers(),
    readFile: (filePath) => host.readFile(filePath),
    writeFiles: (files) => host.writeFiles(files),
    baseline: host.baseline,
    ...extra,
  });

  const notify = (message: string): void => {
    host.emit({ stage: 'stall_diagnosis', message, source: 'pi.stall-diagnosis', visible: true, activity: true });
  };
  const diagnosisActivity = (event: AgentActivityEvent = {}): void => {
    host.emit({
      ...event,
      stage: 'stall_diagnosis',
      source: `pi.stall-diagnosis.${event.source || 'activity'}`,
      visible: false,
      activity: true,
    });
  };
  const currentRecord = (stage: string): string => extractSessionRecord(sessionManager, stageStartEntryId, {
    stage,
    sessionFile: host.session.sessionFile || '',
  });

  const runAgentDiagnosis = async (input: {
    mode: string;
    error: unknown;
    allowRetry: boolean;
    toolCall?: unknown;
    prompt?: string;
  }): Promise<DiagnosisOutcome> => {
    if (payload.is_diagnosis || payload.delegate_diagnosis_to_parent) return { skipped: true };
    if (shouldSkipDiagnosis(input.error, host.signal)) return { skipped: true };
    const editableFiles = input.allowRetry ? await resolveDiagnosisPaths(payload.diagnosis_editable_files, input.error) : [];
    const readOnlyPaths = await resolveDiagnosisPaths(payload.diagnosis_readonly_paths, input.error);
    return diagnoseFailure({
      mode: input.mode,
      title: host.title,
      stage: workflowStage,
      prompt: input.prompt ?? stagePrompt,
      error: input.error,
      toolCall: input.toolCall ?? null,
      record: currentRecord(workflowStage),
      workspaceDir: host.workspaceDir,
      sessionFile: host.session.sessionFile || '',
      stateFile: host.stateFile || '',
      readOnlyPaths,
      editableFiles,
      allowGuide: true,
      allowRetry: input.allowRetry && editableFiles.length > 0,
      diagnoses: stallDiagnoses,
      maxAttempts: STALL_DIAGNOSIS_LIMIT,
      runChildTask: host.runChildTask,
      sourceDir: host.sourceDir,
      signal: host.signal,
      notify,
      onActivity: diagnosisActivity,
    });
  };

  const recordRetry = (message: string, outputContent: string, retryPrompt: string): void => {
    retryAttempts.push({
      attempt: retryAttempts.length + 1,
      at: nowIso(),
      error: compactText(message, 600),
      output_chars: String(outputContent || '').length,
    });
    host.emit({
      stage: 'retry',
      message: `Pi Agent 正在自动修复：${compactText(message, 160)}`,
      source: 'pi.retry',
      visible: true,
      activity: true,
    });
    stagePrompt = retryPrompt;
  };

  const retryPrompt = async (
    request: { kind: string; error?: unknown; report?: AgentValidationReport; mode?: string },
    extra: Record<string, unknown>,
    fallback: string,
  ): Promise<string | null> => {
    if (typeof payload.buildRetryPrompt === 'function') {
      const result = await payload.buildRetryPrompt(request, {
        ...createWorkflowMeta(extra),
        ...extra,
      } as AgentTaskWorkflowMeta & { attempt?: number; max_retries?: number; retry_attempts?: AgentRetryAttempt[] });
      return result === undefined ? fallback : result;
    }
    if (request.kind === 'execution') {
      return defaultExecutionRetryPrompt({
        outputFile: host.outputFile,
        attempt: Number(extra.attempt || 1),
        maxRetries: host.maxRetries,
        error: request.error,
      });
    }
    return fallback;
  };

  while (true) {
    let candidate: AgentTaskCandidate | null = null;
    let acceptedIssues: AgentValidationIssue[] = [];
    const answersBefore = getUserAnswers().length;
    let executionRetries = 0;

    while (true) {
      let report: AgentValidationReport & { issues: AgentValidationIssue[] };
      let restored: string[] = [];
      try {
        if (host.signal.aborted) throw host.signal.reason || new Error('Agent 任务已取消');
        host.setStage(stageIndex, workflowStage);
        host.markPrompted?.(workflowStage);
        host.beforePrompt?.();
        await host.session.prompt(stagePrompt, { expandPromptTemplates: false });
        if (host.signal.aborted) throw host.signal.reason || new Error('Agent 任务已取消');
        const messages = (host.session.messages || []) as Array<Record<string, unknown>>;
        const assistantError = host.getAssistantError(messages);
        if (assistantError) {
          const error = new Error(assistantError) as Error & { piAssistantError?: unknown };
          error.piAssistantError = host.getAssistantErrorDetails?.(messages);
          throw error;
        }
        assistantText = host.summaryEnabled ? host.extractAssistantText(messages) : '';
        // 提交校验前先还原被改动的受保护输入文件；还原本身不算校验失败。
        restored = host.restoreBaseline();
        if (restored.length) {
          host.emit({
            stage: workflowStage,
            message: `程序已还原被改动的受保护文件：${restored.join('、')}`,
            source: 'runtime.baseline.restore',
            activity: true,
            meta: { restored_files: [...restored] },
          });
        }
        const output = host.readOutput();
        let raw: unknown = null;
        if (typeof payload.validateOutput === 'function') {
          raw = await payload.validateOutput(
            { output_content: output.content, assistant_text: assistantText },
            {
              attempt: submission.attempts + 1,
              max_retries: host.maxRetries,
              ...createWorkflowMeta(),
              retry_attempts: [...retryAttempts],
            },
          );
        }
        report = normalizeValidationReport(raw);
        validationResult = report.value;
        candidate = {
          success: true,
          task_id: host.taskId,
          title: host.title,
          output_file: host.outputFile,
          output_content: output.content,
          assistant_text: assistantText,
          session_id: String(host.session.sessionId || ''),
          retry_count: retryAttempts.length,
          retry_attempts: [...retryAttempts],
          validation_result: validationResult,
        };
      } catch (error) {
        if (host.signal.aborted) throw host.signal.reason || error;
        if (executionRetries >= host.maxRetries) {
          if (pendingRepairBackups) {
            pendingRepairBackups.restore();
            pendingRepairBackups = null;
            if (stallDiagnoses.length > 0) stallDiagnoses[stallDiagnoses.length - 1].retryError = compactErrorText(error);
          }
          const outcome = await runAgentDiagnosis({ mode: 'agent_failure', error, allowRetry: true });
          if (!outcome.skipped) {
            if (outcome.action === 'retry' || outcome.action === 'guide') {
              if (outcome.action === 'retry') pendingRepairBackups = outcome.backups || null;
              executionRetries = 0;
              const nextPrompt = buildGuidancePrompt(outcome.diagnosis!, stagePrompt, { mode: 'agent_failure' });
              recordRetry(outcome.diagnosis!.cause, '', nextPrompt);
              continue;
            }
            throw outcome.error || error;
          }
          throw error;
        }
        executionRetries += 1;
        let prompt = await retryPrompt(
          { kind: 'execution', error },
          { attempt: executionRetries, max_retries: host.maxRetries, retry_attempts: [...retryAttempts] },
          '',
        );
        if (prompt === null || prompt === undefined) throw error;
        const restoredNote = restored.length
          ? `程序已还原被改动的文件：${restored.join('、')}。这些文件由程序维护，不要修改。\n`
          : '';
        if (restoredNote && !prompt.startsWith('程序已还原')) prompt = `${restoredNote}${prompt}`;
        recordRetry(compactErrorText(error), host.readOutput().content, prompt);
        continue;
      }

      const decision = submission.inspect(report);
      if (decision.action === 'stop') {
        if (pendingRepairBackups) {
          pendingRepairBackups.restore();
          pendingRepairBackups = null;
        }
        const blocking = report.issues!.filter((issue) => issue.severity === 'blocking');
        const error = new Error(
          `已按最低完成目标再修复一轮，仍存在阻塞流程的问题，任务已停止：\n${blocking.map((issue) => issue.message || '').join('\n')}`,
        ) as DiagnosisError;
        error.agentValidationFailed = true;
        error.issues = report.issues;
        if (stallDiagnoses.length > 0) stallDiagnoses[stallDiagnoses.length - 1].retryError = error.message;
        const outcome = await runAgentDiagnosis({ mode: 'agent_failure', error, allowRetry: true, prompt: stagePrompt });
        if (!outcome.skipped) {
          if (outcome.action === 'retry' || outcome.action === 'guide') {
            if (outcome.action === 'retry') pendingRepairBackups = outcome.backups || null;
            submission = createSubmissionPolicy();
            const nextPrompt = buildGuidancePrompt(outcome.diagnosis!, stagePrompt, { mode: 'agent_failure' });
            recordRetry(outcome.diagnosis!.cause, candidate?.output_content || '', nextPrompt);
            continue;
          }
          throw outcome.error || error;
        }
        throw error;
      }
      if (decision.action === 'accept') {
        if (pendingRepairBackups) {
          pendingRepairBackups.cleanup();
          pendingRepairBackups = null;
        }
        validationResult = report.value;
        acceptedIssues = report.issues || [];
        if (acceptedIssues.length) {
          acceptedSubmissionIssues.push({ stage: workflowStage, issues: acceptedIssues });
          host.emit({
            stage: workflowStage,
            message: `仍有 ${acceptedIssues.length} 项质量问题，保留当前结果继续后续流程：${compactText(acceptedIssues.map((issue) => issue.message || '').join('；'), 200)}`,
            source: 'pi.submission.accepted',
            visible: true,
            activity: true,
          });
        }
        break;
      }

      const businessPrompt = await retryPrompt(
        { kind: 'submission', report, mode: decision.mode },
        { attempt: decision.attempt, retry_attempts: [...retryAttempts] },
        `本次结果文件：${host.outputFile}。在当前会话和工作区修复，保留已完成内容。`,
      );
      const repairDetails = [
        restored.length ? `程序已还原被改动的文件：${restored.join('、')}。这些文件由程序维护，不要修改。` : '',
        businessPrompt || `本次结果文件：${host.outputFile}。在当前会话和工作区修复，保留已完成内容。`,
      ].filter(Boolean).join('\n');
      const nextPrompt = buildSubmissionRepairPrompt(report, decision, repairDetails);
      recordRetry(
        (report.issues || []).map((issue) => issue.message || '').join('\n'),
        candidate?.output_content || '',
        nextPrompt,
      );
    }

    if (typeof payload.continueTask !== 'function') break;
    const completedWorkflowStage = workflowStage;
    const continueMeta = createWorkflowMeta({ validation_result: validationResult, accepted_issues: acceptedIssues });
    let continuation: AgentTaskContinuation | null | undefined = await payload.continueTask(candidate!, continueMeta);

    // 同阶段原样重发且期间没有用户回答即判定空转：先诊断，再按结论续接、收尾或停止。
    if (continuation?.prompt && continuation.stage && continuation.complete !== true) {
      const loop = stageLoop.inspect({
        stage: continuation.stage,
        prompt: continuation.prompt,
        userAnswered: getUserAnswers().length > answersBefore,
      });
      if (loop.stalled) {
        const stalledStage = continuation.stage;
        const stalledPrompt = continuation.prompt;
        try {
          continuation = await resolveStall({
            continuation,
            diagnoses: stallDiagnoses,
            guard: stageLoop,
            meta: continueMeta,
            notify,
            signal: host.signal,
            finisher: payload.stalled_stage_finishers?.[stalledStage],
            runDiagnosis: async ({ attempt, previous, categories }: { attempt: number; previous: any[]; categories: string[] }) => runDiagnosisTask({
              runChildTask: host.runChildTask,
              title: host.title,
              stage: stalledStage,
              prompt: stalledPrompt,
              sourceDir: host.sourceDir,
              workspaceDir: host.workspaceDir,
              sessionFile: host.session.sessionFile || '',
              stateFile: host.stateFile || '',
              record: currentRecord(stalledStage),
              categories,
              attempt,
              previous,
              signal: host.signal,
              onActivity: diagnosisActivity,
            }),
          });
        } catch (error) {
          if ((error as { code?: string })?.code === 'AGENT_STALLED_LOOP') {
            host.emit({
              stage: 'stalled_loop',
              message: (error as Error).message,
              source: 'pi.stage-loop',
              visible: true,
              activity: false,
            });
          }
          throw error;
        }
      }
    }

    if (!continuation || continuation.complete === true || !continuation.prompt) break;
    const continuationFiles = Array.isArray(continuation.files) ? continuation.files : [];
    if (continuationFiles.length) await host.writeFiles(continuationFiles);
    if (typeof host.prepareOutputFiles === 'function') await host.prepareOutputFiles(continuation.prepare_output_files);
    const nextIndex = Number.isFinite(Number(continuation.stage_index))
      ? Number(continuation.stage_index)
      : stageIndex + 1;
    const continuationStage = continuation.stage || `workflow_stage_${nextIndex}`;
    if (continuationStage !== completedWorkflowStage) {
      submission = createSubmissionPolicy();
      stallDiagnoses = [];
      stageStartEntryId = sessionManager?.getLeafId?.() ?? null;
    }
    stageIndex = nextIndex;
    workflowStage = continuationStage;
    stagePrompt = continuation.prompt;
    // 与压缩并行的程序步骤：先登记错误处理，压缩结束后再等待其完成，之后才发送提示词。
    const beforePrompt = continuation.await_before_prompt ? Promise.resolve(continuation.await_before_prompt) : null;
    beforePrompt?.catch(() => {});
    if (continuation.compact_before_prompt === true && typeof host.runStageCompaction === 'function') {
      await host.runStageCompaction(continuationStage, continuation);
    }
    if (beforePrompt) {
      try {
        await beforePrompt;
      } catch (error) {
        if (host.signal.aborted) throw host.signal.reason || error;
        throw error;
      }
      if (host.signal.aborted) throw host.signal.reason || new Error('Agent 任务已取消');
    }
    host.setStage(stageIndex, workflowStage);
    host.emit({
      stage: continuationStage,
      message: continuation.message || 'Agent 正在继续执行下一阶段',
      source: 'pi.workflow.continue',
      visible: Boolean(continuation.message),
      activity: true,
    });
  }

  return {
    output: host.readOutput(),
    assistantText,
    validationResult,
    acceptedSubmissionIssues,
    retryCount: retryAttempts.length,
    retryAttempts: [...retryAttempts],
    finalStage: workflowStage,
    finalStageIndex: stageIndex,
  };
}
