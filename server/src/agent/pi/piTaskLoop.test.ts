import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AgentActivityEvent,
  AgentRetryAttempt,
  AgentRunTaskPayload,
  AgentRunTaskResult,
  AgentTaskFile,
  AgentValidationReport,
} from '../types';
import { runPiTaskLoop, type PiTaskLoopHost } from './piTaskLoop';
import { AGENT_STALLED_LOOP_CODE } from './piStallDiagnosis';

interface HarnessState {
  prompts: string[];
  outputs: string;
  assistantText: string;
  assistantError: string | null;
  events: AgentActivityEvent[];
  written: AgentTaskFile[];
  files: Map<string, string>;
  retryAttempts: AgentRetryAttempt[];
  userAnswers: Array<Record<string, unknown>>;
  stageIndex: number;
  workflowStage: string;
  restoreCount: number;
  compactions: number;
}

function makeHarness(input: {
  payload?: Partial<AgentRunTaskPayload>;
  maxRetries?: number;
  onPrompt?: (prompt: string, state: HarnessState, call: number) => void | Promise<void>;
  runChildTask?: (payload: AgentRunTaskPayload) => Promise<AgentRunTaskResult>;
} = {}) {
  const state: HarnessState = {
    prompts: [],
    outputs: 'initial-output',
    assistantText: 'assistant-text',
    assistantError: null,
    events: [],
    written: [],
    files: new Map(),
    retryAttempts: [],
    userAnswers: [],
    stageIndex: 0,
    workflowStage: 'stage-1',
    restoreCount: 0,
    compactions: 0,
  };
  const payload: AgentRunTaskPayload = {
    validateOutput: (candidate) => ({ value: candidate.output_content, issues: [] }),
    ...input.payload,
  };
  const session = {
    sessionId: 'session-1',
    sessionFile: '/tmp/session-1.jsonl',
    messages: [],
    sessionManager: { getLeafId: () => 'entry-1' },
    prompt: async (text: string) => {
      state.prompts.push(text);
      if (input.onPrompt) await input.onPrompt(text, state, state.prompts.length);
    },
  };
  const host: PiTaskLoopHost = {
    payload,
    session,
    taskId: 'task-1',
    title: '测试任务',
    outputFile: 'result.json',
    workspaceDir: '/tmp/ws',
    prompt: 'initial prompt',
    stageIndex: 0,
    workflowStage: 'stage-1',
    maxRetries: input.maxRetries ?? 1,
    summaryEnabled: true,
    retryAttempts: state.retryAttempts,
    signal: new AbortController().signal,
    readOutput: () => ({ path: '/tmp/ws/result.json', content: state.outputs }),
    restoreBaseline: () => {
      state.restoreCount += 1;
      return [];
    },
    emit: (event) => state.events.push(event),
    getAssistantError: () => state.assistantError,
    getAssistantErrorDetails: () => null,
    extractAssistantText: () => state.assistantText,
    readFile: (filePath) => state.files.get(filePath) || '',
    writeFiles: async (files) => {
      state.written.push(...files);
      for (const file of files) state.files.set(file.path, file.content);
    },
    prepareOutputFiles: async () => {},
    setStage: (index, stage) => {
      state.stageIndex = index;
      state.workflowStage = stage;
    },
    markPrompted: () => {},
    getUserQuestionAnswers: () => state.userAnswers,
    runChildTask: input.runChildTask || (async () => {
      throw new Error('未预期的诊断子任务');
    }),
    runStageCompaction: async () => {
      state.compactions += 1;
    },
    baseline: {},
  };
  return { host, state, payload };
}

test('piTaskLoop：continueTask 多阶段推进、写入阶段文件并返回最终阶段', async () => {
  const continues: number[] = [];
  const { host, state, payload } = makeHarness({
    onPrompt: (_text, s, call) => {
      s.outputs = `output-${call}`;
    },
    payload: {
      continueTask: async (_candidate, meta) => {
        continues.push(meta.stage);
        if (meta.stage === 0) {
          return {
            stage: 'stage-2',
            stage_index: 1,
            prompt: 'second prompt',
            files: [{ path: 'input-2.json', content: '{"next":true}' }],
          };
        }
        return { complete: true };
      },
    },
  });
  assert.equal(payload.continueTask !== undefined, true);
  const result = await runPiTaskLoop(host);
  assert.deepEqual(state.prompts, ['initial prompt', 'second prompt']);
  assert.deepEqual(continues, [0, 1]);
  assert.equal(state.written.length, 1);
  assert.equal(state.written[0].path, 'input-2.json');
  assert.equal(state.stageIndex, 1);
  assert.equal(state.workflowStage, 'stage-2');
  assert.equal(result.finalStage, 'stage-2');
  assert.equal(result.validationResult, 'output-2');
  assert.equal(result.retryCount, 0);
});

test('piTaskLoop：提交策略先按阻塞问题修复，再接受结果', async () => {
  let validationCalls = 0;
  const retryRequests: Array<{ kind: string; mode?: string; message?: string }> = [];
  const { host, state } = makeHarness({
    onPrompt: (_text, s, call) => {
      s.outputs = `output-${call}`;
    },
    payload: {
      continueTask: async () => ({ complete: true }),
      buildRetryPrompt: async (request, meta) => {
        retryRequests.push({
          kind: request.kind,
          mode: request.mode,
          message: request.report?.issues?.[0]?.message,
        });
        assert.equal(meta.stage, 0);
        return request.kind === 'submission' ? '请按业务清单修复后再提交' : null;
      },
      validateOutput: (candidate): AgentValidationReport => {
        validationCalls += 1;
        if (validationCalls === 1) {
          return {
            value: null,
            issues: [{ severity: 'blocking', message: '缺少关键章节' }],
          };
        }
        return { value: candidate.output_content, issues: [] };
      },
    },
  });
  const result = await runPiTaskLoop(host);
  assert.equal(state.prompts.length, 2);
  assert.match(state.prompts[1], /请按业务清单修复后再提交/);
  assert.match(state.prompts[1], /缺少关键章节/);
  assert.match(state.prompts[1], /第 1 次提交修复/);
  assert.equal(retryRequests[0].kind, 'submission');
  assert.equal(retryRequests[0].mode, 'normal');
  assert.equal(retryRequests[0].message, '缺少关键章节');
  assert.equal(state.retryAttempts.length, 1);
  assert.equal(result.validationResult, 'output-2');
  assert.ok(state.events.some((event) => event.source === 'pi.retry'));
});

test('piTaskLoop：执行异常消耗重试预算，按业务提示在同一会话重试', async () => {
  const { host, state } = makeHarness({
    maxRetries: 1,
    onPrompt: (_text, s, call) => {
      if (call === 1) throw new Error('第一次执行失败');
      s.outputs = 'recovered-output';
    },
    payload: {
      continueTask: async () => ({ complete: true }),
      buildRetryPrompt: async (request) => {
        assert.equal(request.kind, 'execution');
        return '请修复执行错误';
      },
    },
  });
  const result = await runPiTaskLoop(host);
  assert.deepEqual(state.prompts, ['initial prompt', '请修复执行错误']);
  assert.equal(state.retryAttempts.length, 1);
  assert.equal(result.validationResult, 'recovered-output');
  assert.equal(result.retryCount, 1);
  assert.equal(state.restoreCount, 1);
});

function diagnosisChild(category: 'guide' | 'stop' | 'finish', extra: Record<string, unknown> = {}) {
  const calls: AgentRunTaskPayload[] = [];
  const runChildTask = async (payload: AgentRunTaskPayload): Promise<AgentRunTaskResult> => {
    calls.push(payload);
    return {
      success: true,
      task_id: 'diagnosis-task',
      title: payload.title || '故障诊断',
      workspace_dir: '/tmp/diagnosis',
      output_file: '诊断结论.json',
      output_content: '{}',
      assistant_text: '',
      diff: [],
      session_id: 'diagnosis-session',
      retry_count: 0,
      retry_attempts: [],
      validation_result: { category, cause: '诊断原因', ...extra },
    };
  };
  return { calls, runChildTask };
}

test('piTaskLoop：同阶段同提示空转三轮后启动诊断，并按 guide 继续', async () => {
  const diagnosis = diagnosisChild('guide', { guidance: '请先检查输出文件' });
  let continueCalls = 0;
  const { host, state } = makeHarness({
    onPrompt: (_text, s, call) => {
      s.outputs = `output-${call}`;
    },
    runChildTask: diagnosis.runChildTask,
    payload: {
      continueTask: async () => {
        continueCalls += 1;
        return continueCalls <= 4
          ? { stage: 'stage-1', prompt: 'same prompt' }
          : { complete: true };
      },
    },
  });
  const result = await runPiTaskLoop(host);
  assert.equal(diagnosis.calls.length, 1);
  assert.equal(diagnosis.calls[0].is_diagnosis, true);
  assert.equal(diagnosis.calls[0].failure_handled_by_parent, true);
  assert.match(state.prompts[4], /诊断原因：诊断原因/);
  assert.match(state.prompts[4], /请先检查输出文件/);
  assert.equal(continueCalls, 5);
  assert.equal(result.retryCount, 0);
  assert.ok(state.events.some((event) => event.source === 'pi.stall-diagnosis' && event.visible === true));
});

test('piTaskLoop：空转诊断 stop 抛出 AGENT_STALLED_LOOP', async () => {
  const diagnosis = diagnosisChild('stop', { user_message: '请人工检查业务材料' });
  const { host, state } = makeHarness({
    runChildTask: diagnosis.runChildTask,
    payload: {
      continueTask: async () => ({ stage: 'stage-1', prompt: 'same prompt' }),
    },
  });
  await assert.rejects(
    () => runPiTaskLoop(host),
    (error: any) => error?.code === AGENT_STALLED_LOOP_CODE && /请人工检查业务材料/.test(String(error?.message || '')),
  );
  assert.ok(state.events.some((event) => event.source === 'pi.stage-loop' && event.visible === true));
});

test('piTaskLoop：空转诊断 finish 交由阶段收尾函数结束', async () => {
  const diagnosis = diagnosisChild('finish', { user_message: '剩余内容不影响流程' });
  let finisherCalls = 0;
  let continueCalls = 0;
  const { host, state } = makeHarness({
    runChildTask: diagnosis.runChildTask,
    payload: {
      continueTask: async () => {
        continueCalls += 1;
        return { stage: 'stage-1', prompt: 'same prompt' };
      },
      stalled_stage_finishers: {
        'stage-1': async (meta) => {
          finisherCalls += 1;
          assert.equal((meta.diagnosis as any)?.category, 'finish');
          return { complete: true };
        },
      },
    },
  });
  const result = await runPiTaskLoop(host);
  assert.equal(finisherCalls, 1);
  assert.equal(continueCalls, 4);
  assert.equal(result.finalStage, 'stage-1');
  assert.ok(state.events.some((event) => event.source === 'pi.stall-diagnosis'));
});

test('piTaskLoop：执行失败诊断返回 guide 后继续原会话并成功', async () => {
  const diagnosis = diagnosisChild('guide', { guidance: '减少工具调用后重试' });
  let failedOnce = false;
  const { host, state } = makeHarness({
    maxRetries: 0,
    onPrompt: (_text, s) => {
      if (!failedOnce) {
        failedOnce = true;
        throw new Error('执行失败');
      }
      s.outputs = 'fixed-output';
    },
    runChildTask: diagnosis.runChildTask,
    payload: {
      diagnosis_editable_files: [],
      continueTask: async () => ({ complete: true }),
    },
  });
  const result = await runPiTaskLoop(host);
  assert.equal(diagnosis.calls.length, 1);
  assert.equal(state.prompts.length, 2);
  assert.match(state.prompts[1], /减少工具调用后重试/);
  assert.equal(result.validationResult, 'fixed-output');
  assert.equal(state.retryAttempts.length, 1);
});

test('piTaskLoop：诊断子任务自身失败时不递归诊断', async () => {
  const diagnosis = diagnosisChild('guide', { guidance: '不应被调用' });
  const { host } = makeHarness({
    maxRetries: 0,
    onPrompt: () => {
      throw new Error('诊断子任务执行失败');
    },
    runChildTask: diagnosis.runChildTask,
    payload: {
      is_diagnosis: true,
      continueTask: async () => ({ complete: true }),
    },
  });
  await assert.rejects(() => runPiTaskLoop(host), /诊断子任务执行失败/);
  assert.equal(diagnosis.calls.length, 0);
});

test('piTaskLoop：continuation 的压缩与并行程序步骤在下一阶段前完成', async () => {
  let releaseBeforePrompt: (() => void) | null = null;
  const awaitBeforePrompt = new Promise<void>((resolve) => {
    releaseBeforePrompt = resolve;
  });
  let beforePromptResolved = false;
  awaitBeforePrompt.then(() => {
    beforePromptResolved = true;
  });
  const { host, state } = makeHarness({
    onPrompt: (_text, s, call) => {
      s.outputs = `output-${call}`;
    },
    payload: {
      continueTask: async (_candidate, meta) => {
        if (meta.stage === 0) {
          setTimeout(() => releaseBeforePrompt?.(), 20);
          return {
            stage: 'stage-2',
            stage_index: 1,
            prompt: 'second prompt',
            compact_before_prompt: true,
            await_before_prompt: awaitBeforePrompt,
          };
        }
        return { complete: true };
      },
    },
  });
  const result = await runPiTaskLoop(host);
  assert.equal(beforePromptResolved, true);
  assert.equal(state.compactions, 1);
  assert.deepEqual(state.prompts, ['initial prompt', 'second prompt']);
  assert.equal(result.finalStage, 'stage-2');
});
