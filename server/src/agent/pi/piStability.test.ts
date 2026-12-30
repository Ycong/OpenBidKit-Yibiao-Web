import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkspaceBaseline } from './piWorkspaceBaseline';
import {
  PI_NO_SUMMARY_INSTRUCTIONS,
  installTaskCompletionHook,
  withTaskCompletionParameter,
} from './piSummaryControl';
import {
  AGENT_REPORTED_FAILURE_CODE,
  TERMINATION_OPTIONS,
  buildContinueInstruction,
  buildTerminationQuestion,
  createPiTaskFailureTool,
} from './piTaskFailureTool';
import { STAGE_LOOP_LIMIT, createStageLoopGuard } from './piStageLoopGuard';
import { buildSubmissionRepairPrompt, createSubmissionPolicy } from './piSubmissionPolicy';
import {
  AGENT_STALLED_LOOP_CODE,
  STALL_DIAGNOSIS_LIMIT,
  TASK_DIAGNOSED_FAILURE_CODE,
  buildDiagnosisPrompt,
  buildGuidancePrompt,
  buildProgramContextMarkdown,
  buildWorkspaceInstructions,
  createDiagnosedFailureError,
  createEditableBackups,
  createStalledLoopError,
  diagnoseFailure,
  extractSessionRecord,
  parseDiagnosis,
  resolveStall,
  runStepWithDiagnosis,
  shouldSkipDiagnosis,
} from './piStallDiagnosis';

const fakeType = {
  Object: (properties: unknown, options?: unknown) => ({ type: 'object', properties, options }),
  String: (options: Record<string, unknown>) => ({ type: 'string', ...options }),
} as any;

test('piWorkspaceBaseline：保护输入文件，被改或被删时在提交前还原', () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-baseline-ws-'));
  const baselineDir = path.join(workspaceDir, '..', `${path.basename(workspaceDir)}-baseline`);
  try {
    fs.writeFileSync(path.join(workspaceDir, 'input.md'), '原始输入内容', 'utf8');
    fs.writeFileSync(path.join(workspaceDir, 'free.md'), '可自由修改', 'utf8');
    const baseline = createWorkspaceBaseline({ workspaceDir, baselineDir });
    baseline.protect('input', ['input.md']);
    baseline.setGroup('other', ['free.md']);
    baseline.release('other', ['free.md']);
    assert.deepEqual(baseline.files('input'), ['input.md']);
    assert.deepEqual(baseline.files('other'), []);

    fs.writeFileSync(path.join(workspaceDir, 'input.md'), '被 Agent 改坏', 'utf8');
    let restored = baseline.restore();
    assert.deepEqual(restored, ['input.md']);
    assert.equal(fs.readFileSync(path.join(workspaceDir, 'input.md'), 'utf8'), '原始输入内容');
    assert.equal(fs.readFileSync(path.join(workspaceDir, 'free.md'), 'utf8'), '可自由修改');
    // 内容未变时再次还原不重复写入。
    assert.deepEqual(baseline.restore(), []);

    fs.rmSync(path.join(workspaceDir, 'input.md'));
    restored = baseline.restore();
    assert.deepEqual(restored, ['input.md']);
    assert.equal(fs.readFileSync(path.join(workspaceDir, 'input.md'), 'utf8'), '原始输入内容');

    baseline.saveRecord('check', { image: '原文' });
    assert.deepEqual(baseline.loadRecord('check'), { image: '原文' });
    assert.equal(baseline.loadRecord('missing'), null);
    assert.throws(() => baseline.protect('bad', ['../escape.md']), /必须位于工作区内/);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    fs.rmSync(baselineDir, { recursive: true, force: true });
  }
});

test('piSummaryControl：附加 task_complete 参数、跳过不可结束工具、整批成功后终止本轮', async () => {
  assert.match(PI_NO_SUMMARY_INSTRUCTIONS, /本次调用已关闭结束总结/);
  let seenParams: Record<string, unknown> | null = null;
  const tool = {
    name: 'apply-edits',
    parameters: { properties: { edits: { type: 'array' } } },
    execute: async (_id: string, params: Record<string, unknown>) => {
      seenParams = params;
      return { ok: true };
    },
  };
  const wrapped = withTaskCompletionParameter(tool);
  assert.ok((wrapped as any).parameters?.properties?.task_complete);
  await wrapped.execute?.('id', { edits: [1], task_complete: true });
  assert.deepEqual(seenParams, { edits: [1] });
  const askTool = { name: 'ask-user' };
  assert.equal(withTaskCompletionParameter(askTool), askTool);
  const failureTool = { name: 'report-failure' };
  assert.equal(withTaskCompletionParameter(failureTool), failureTool);

  let called = 0;
  const agent: any = {
    afterToolCall: async () => { called += 1; return { final: true }; },
  };
  installTaskCompletionHook(agent);
  const terminated = await agent.afterToolCall({
    assistantMessage: { content: [{ type: 'toolCall', name: 'apply-edits', arguments: { task_complete: true } }] },
    result: { isError: false },
  });
  assert.equal(terminated.terminate, true);
  assert.equal(called, 1);
  const failed = await agent.afterToolCall({
    assistantMessage: { content: [{ type: 'toolCall', name: 'apply-edits', arguments: { task_complete: true } }] },
    result: { isError: true },
  });
  assert.equal(failed.terminate, false);
  const noComplete = await agent.afterToolCall({
    assistantMessage: { content: [{ type: 'toolCall', name: 'apply-edits', arguments: { task_complete: false } }] },
    result: { isError: false },
  });
  assert.equal(noComplete.terminate, undefined);
  const finalHook: any = { afterToolCall: undefined };
  installTaskCompletionHook(finalHook, (part: any) => part.name === 'write');
  const finalResult = await finalHook.afterToolCall({
    assistantMessage: { content: [{ type: 'toolCall', name: 'write', arguments: {} }] },
    result: { isError: false },
  });
  assert.equal(finalResult.terminate, true);
});

test('piTaskFailureTool：父会话直接报告失败；用户终止/继续/自定义要求的二次确认', async () => {
  const reported: Array<{ reason: string; confirmed?: boolean }> = [];
  const direct = createPiTaskFailureTool({
    Type: fakeType,
    reportTaskFailure: (reason, options) => reported.push({
      reason,
      ...(options?.userConfirmedTermination === true ? { confirmed: true } : {}),
    }),
  });
  const directResult: any = await (direct.execute as any)('call-1', { reason: '缺少必要的招标文件' });
  assert.equal(directResult.details.reported, true);
  assert.deepEqual(reported, [{ reason: '缺少必要的招标文件' }]);

  const requests: any[] = [];
  const tool = createPiTaskFailureTool({
    Type: fakeType,
    reportTaskFailure: (reason, options) => reported.push({
      reason,
      ...(options?.userConfirmedTermination === true ? { confirmed: true } : {}),
    }),
    requestTerminationDecision: async (request) => {
      requests.push(request);
      return { selected_option: TERMINATION_OPTIONS[1].label };
    },
  });
  assert.match(buildTerminationQuestion('无法继续'), /降低质量要求/);
  const terminated: any = await (tool.execute as any)('call-2', { reason: '资料不足' });
  assert.equal(terminated.details.terminated, true);
  assert.equal(reported.at(-1)?.reason, '资料不足（已按您的选择终止任务）');
  assert.equal(reported.at(-1)?.confirmed, true);
  assert.equal(requests[0].auto_answer, true);
  assert.equal(requests[0].options.length, 3);

  const continuedAnswers = [
    { selected_option: TERMINATION_OPTIONS[0].label, is_custom: true, answer: '保留章节结构' },
    { selected_option: TERMINATION_OPTIONS[0].label },
  ];
  const continueTool = createPiTaskFailureTool({
    Type: fakeType,
    reportTaskFailure: (reason, options) => reported.push({
      reason,
      ...(options?.userConfirmedTermination === true ? { confirmed: true } : {}),
    }),
    requestTerminationDecision: async (request) => {
      requests.push(request);
      return continuedAnswers.shift() || {};
    },
  });
  const continued: any = await (continueTool.execute as any)('call-3', { reason: '资料不足' });
  assert.equal(continued.details.terminated, false);
  assert.match(continued.content[0].text, /不得以同一原因再次请求终止/);
  assert.match(continued.content[0].text, /用户补充要求：保留章节结构/);
  assert.equal(requests[1].auto_answer, true);
  const continuedAgain: any = await (continueTool.execute as any)('call-4', { reason: '资料不足' });
  assert.match(continuedAgain.content[0].text, /质量要求已放宽/);
  assert.equal(requests[2].auto_answer, false);
  assert.match(buildContinueInstruction({ is_custom: false }), /质量要求已放宽/);
});

test('piStageLoopGuard / piSubmissionPolicy：空转判定与修复策略/提示词', () => {
  assert.equal(STAGE_LOOP_LIMIT, 3);
  const guard = createStageLoopGuard();
  assert.deepEqual(guard.inspect({ stage: 's1', prompt: 'A' }), { stalled: false, repeats: 0 });
  assert.deepEqual(guard.inspect({ stage: 's1', prompt: 'A' }), { stalled: false, repeats: 1 });
  assert.deepEqual(guard.inspect({ stage: 's1', prompt: 'A' }), { stalled: false, repeats: 2 });
  assert.deepEqual(guard.inspect({ stage: 's1', prompt: 'A' }), { stalled: true, repeats: 3 });
  assert.deepEqual(guard.inspect({ stage: 's1', prompt: 'A', userAnswered: true }), { stalled: false, repeats: 0 });
  guard.inspect({ stage: 's1', prompt: 'B' });
  guard.inspect({ stage: 's1', prompt: 'B' });
  guard.inspect({ stage: 's1', prompt: 'B' });
  guard.restart();
  assert.deepEqual(guard.inspect({ stage: 's1', prompt: 'B' }), { stalled: false, repeats: 1 });

  const policy = createSubmissionPolicy();
  assert.deepEqual(policy.inspect({ issues: [] }), { action: 'accept' });
  const issue = { severity: 'blocking', message: '缺少章节' };
  assert.equal(policy.inspect({ issues: [issue] }).mode, 'normal');
  assert.equal(policy.attempts, 1);
  const second = policy.inspect({ issues: [issue] });
  assert.equal(second.mode, 'change-strategy');
  const third = policy.inspect({ issues: [issue] });
  assert.equal(third.mode, 'minimum');
  assert.equal(policy.inspect({ issues: [issue] }).action, 'stop');
  assert.equal(createSubmissionPolicy().inspect({ issues: [{ severity: 'quality', message: '文字可优化' }] }).mode, 'normal');
  assert.match(buildSubmissionRepairPrompt({ issues: [issue], minimumGoal: '写出必需文件' }, third, '业务提示'), /最低完成目标：写出必需文件/);
  assert.match(buildSubmissionRepairPrompt({ issues: [issue] }, second), /更换具体处理方法/);
});

test('piStallDiagnosis：短路规则、错误构造、Schema 校验与提示词/记录', () => {
  assert.equal(shouldSkipDiagnosis(new Error('临时网络断开')), false);
  assert.equal(shouldSkipDiagnosis(Object.assign(new Error('x'), { status: 402 })), true);
  assert.equal(shouldSkipDiagnosis(Object.assign(new Error('x'), { code: 'TASK_CANCELLED' })), true);
  assert.equal(shouldSkipDiagnosis(null), true);
  assert.equal(createStalledLoopError('卡住').code, AGENT_STALLED_LOOP_CODE);
  const diagnosed = createDiagnosedFailureError('请补充文件', { diagnosisFailed: true });
  assert.equal(diagnosed.code, TASK_DIAGNOSED_FAILURE_CODE);
  assert.equal(diagnosed.userMessage, '请补充文件');
  assert.equal(diagnosed.diagnosisFailed, true);

  assert.equal(STALL_DIAGNOSIS_LIMIT, 2);
  assert.ok(parseDiagnosis(JSON.stringify({ category: 'retry', cause: '文件损坏', evidence: ['记录'], repair_summary: '已修复' }), ['retry', 'stop']).value);
  assert.match(parseDiagnosis('not json', ['stop']).issues[0].message, /不是有效 JSON/);
  assert.match(parseDiagnosis(JSON.stringify({ category: 'guide', cause: 'x', evidence: ['y'] }), ['guide', 'stop']).issues[0].message, /guidance/);
  assert.match(parseDiagnosis(JSON.stringify({ category: 'stop', cause: 'x', evidence: ['y'] }), ['stop']).issues[0].message, /user_message/);
  assert.match(parseDiagnosis(JSON.stringify({ category: 'retry', cause: 'x', evidence: ['y'], repair_summary: 'ok', unknown: 1 }), ['retry']).issues[0].message, /不符合要求/);

  const record = extractSessionRecord({
    getBranch: () => [
      { id: 'u1', type: 'message', message: { role: 'user', content: [{ type: 'text', text: '阶段提示' }] } },
      { id: 'a1', type: 'message', message: { role: 'assistant', content: [
        { type: 'text', text: '尝试处理' },
        { type: 'toolCall', name: 'write', arguments: { path: 'a.md' } },
      ] } },
      { id: 't1', type: 'message', message: { role: 'toolResult', toolName: 'write', isError: true, content: [{ type: 'text', text: '写入失败' }] } },
    ],
  }, null, { stage: '生成', sessionFile: '/tmp/s.jsonl' });
  assert.match(record, /阶段提示/);
  assert.match(record, /调用 write/);
  assert.match(record, /写入失败/);
  assert.match(record, /完整会话文件/);

  const context = buildProgramContextMarkdown({
    title: '测试任务', stage: '生成', goal: '写出文件', progress: '3/10',
    error: Object.assign(new Error('工具失败'), { code: 'E_TOOL' }) as any,
    toolCall: { name: 'write', params: { path: 'a.md' }, consecutiveFailures: 3, sameErrorFailures: 3, recentErrors: ['报错1', '报错2'] },
  });
  assert.match(context, /失败的工具调用/);
  assert.match(context, /连续失败次数：3/);
  assert.match(context, /E_TOOL/);
  const prompt = buildDiagnosisPrompt({
    title: '测试任务', stage: '生成', prompt: '原始提示', categories: ['guide', 'stop'], attempt: 1, previous: [],
    readOnlyPaths: ['/tmp/read'], editableFiles: ['/tmp/edit'],
  });
  assert.match(prompt, /本任务例外|允许直接修复的工作副本/);
  assert.match(prompt, /诊断结论\.json/);
  assert.match(buildWorkspaceInstructions(['/tmp/read'], ['/tmp/edit']), /可写工作副本/);
  assert.match(buildGuidancePrompt({ category: 'guide', cause: '原因', guidance: '按步骤执行', evidence: [] }, '原阶段要求', { mode: 'stall' }), /连续 3 轮/);
});

test('piStallDiagnosis：备份还原与 diagnoseFailure/runStepWithDiagnosis/resolveStall 编排', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-diagnosis-test-'));
  try {
    const target = path.join(dir, 'draft.md');
    fs.writeFileSync(target, '原始内容', 'utf8');
    const backups = createEditableBackups([target]);
    fs.writeFileSync(target, '被修改', 'utf8');
    backups.restore();
    assert.equal(fs.readFileSync(target, 'utf8'), '原始内容');
    fs.rmSync(target);
    const again = createEditableBackups([target]);
    fs.writeFileSync(target, '诊断新建', 'utf8');
    again.restore();
    assert.equal(fs.existsSync(target), false);

    const retryDiagnosis = { category: 'retry', cause: '修复文件', evidence: ['现场'], repair_summary: '重写输出文件' };
    const childPayloads: any[] = [];
    const retryOutcome = await diagnoseFailure({
      title: '测试', stage: '生成', error: new Error('校验失败'), editableFiles: [target],
      allowRetry: true, runChildTask: async (payload: any) => {
        childPayloads.push(payload);
        return { validation_result: retryDiagnosis };
      },
    });
    assert.equal(retryOutcome.action, 'retry');
    assert.deepEqual(retryOutcome.diagnosis, retryDiagnosis);
    assert.equal(childPayloads[0].summary_enabled, false);
    assert.equal(childPayloads[0].is_diagnosis, true);
    assert.equal(childPayloads[0].failure_handled_by_parent, true);
    assert.equal(childPayloads[0].output_file, '诊断结论.json');
    retryOutcome.backups?.cleanup();

    const guideOutcome = await diagnoseFailure({
      title: '测试', error: new Error('校验失败'), allowGuide: true,
      runChildTask: async () => ({ validation_result: { category: 'guide', cause: '操作错误', evidence: ['记录'], guidance: '重新读取输出' } }),
    });
    assert.equal(guideOutcome.action, 'guide');

    const stopOutcome = await diagnoseFailure({
      title: '测试', error: new Error('无文件'), maxAttempts: 1, diagnoses: [{ diagnosis: { category: 'stop', cause: 'x', user_message: '缺少必需文件' } }],
      runChildTask: async () => { throw new Error('不应启动诊断'); },
    });
    assert.equal(stopOutcome.action, 'stop');
    assert.equal(stopOutcome.error?.message, '缺少必需文件');
    assert.equal(stopOutcome.error?.code, TASK_DIAGNOSED_FAILURE_CODE);

    const failedOutcome = await diagnoseFailure({
      title: '测试', error: new Error('无文件'),
      runChildTask: async () => { throw new Error('子任务不可用'); },
    });
    assert.equal(failedOutcome.action, 'stop');
    assert.equal(failedOutcome.error?.diagnosisFailed, true);
    assert.deepEqual(await diagnoseFailure({ title: '测试', error: Object.assign(new Error('x'), { code: 'TASK_CANCELLED' }), runChildTask: async () => ({}) }), { skipped: true });

    // runStepWithDiagnosis：首次 work 失败 → 诊断 retry → 第二次 work 成功。
    let workCalls = 0;
    let cleaned = 0;
    const stepResult = await runStepWithDiagnosis({
      title: '步骤', work: async () => {
        workCalls += 1;
        if (workCalls === 1) throw new Error('首次失败');
        return 'ok';
      },
      diagnose: async () => ({
        action: 'retry',
        diagnosis: retryDiagnosis,
        backups: { files: [], restore() {}, cleanup() { cleaned += 1; } },
      }),
    });
    assert.equal(stepResult, 'ok');
    assert.equal(workCalls, 2);
    assert.equal(cleaned, 1);

    // resolveStall：guide 改写提示并重启 guard；finish 交给收尾；stop 抛空转错误；用尽诊断也抛错。
    let restarted = 0;
    const stalled = await resolveStall({
      continuation: { prompt: '原提示', stage: 's1' },
      diagnoses: [],
      guard: { restart: () => { restarted += 1; } },
      meta: { stage: 's1' },
      notify: () => undefined,
      runDiagnosis: async () => ({ category: 'guide', cause: '操作错误', evidence: ['记录'], guidance: '重新读取输出' }),
    });
    assert.match(stalled.prompt, /处理说明：重新读取输出/);
    assert.equal(restarted, 1);
    const finished = await resolveStall({
      continuation: { prompt: '原提示', stage: 's1' },
      diagnoses: [],
      guard: { restart: () => undefined },
      meta: { stage: 's1' },
      finisher: (meta: any) => ({ finished: true, meta }),
      notify: () => undefined,
      runDiagnosis: async () => ({ category: 'finish', cause: '剩余工作无关', evidence: ['记录'], user_message: '部分内容未完成' }),
    });
    assert.equal(finished.finished, true);
    await assert.rejects(() => resolveStall({
      continuation: { prompt: '原提示' },
      diagnoses: [],
      guard: { restart: () => undefined },
      notify: () => undefined,
      runDiagnosis: async () => ({ category: 'stop', cause: '无法继续', evidence: ['记录'], user_message: '无法继续生成' }),
    }), (error: any) => error.code === AGENT_STALLED_LOOP_CODE && /无法继续生成/.test(error.message));
    await assert.rejects(() => resolveStall({
      continuation: { prompt: '原提示' },
      diagnoses: [{ diagnosis: { category: 'stop', cause: 'x' } }, { error: '诊断失败' }],
      guard: { restart: () => undefined },
      notify: () => undefined,
      runDiagnosis: async () => { throw new Error('不应再诊断'); },
    }), (error: any) => error.code === AGENT_STALLED_LOOP_CODE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('piTaskFailureTool：错误码常量与终止选项稳定', () => {
  assert.equal(AGENT_REPORTED_FAILURE_CODE, 'AGENT_REPORTED_FAILURE');
  assert.deepEqual(TERMINATION_OPTIONS.map((item) => item.label), ['降低质量继续', '终止任务', '补充处理要求']);
});
