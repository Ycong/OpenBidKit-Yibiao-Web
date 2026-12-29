import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createAgentV2LoopGuard,
  createAgentV2State,
  createAgentV2SubmissionPolicy,
  beginAgentV2Stage,
  endAgentV2Stage,
  summarizeAgentV2State,
} from './stateMachine';
import { createAgentV2StateStore } from './stateStore';
import { runAgentV2Task } from './task';
import type { AgentV2State } from './types';

async function withTempStore<T>(run: (store: ReturnType<typeof createAgentV2StateStore>, dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-v2-test-'));
  try {
    return await run(createAgentV2StateStore({ dataDir: dir }), dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('Agent V2：规划→执行→校验→修复→完成，阶段/日志/阶段统计与检查点落盘', async () => {
  await withTempStore(async (store) => {
    const snapshots: AgentV2State[] = [];
    const logs: string[] = [];
    let executed = 0;
    let repairs = 0;
    const result = await runAgentV2Task<string>({
      projectId: 7,
      taskType: 'test-stage-repair',
      taskId: 'task-1',
      title: '阶段推进测试',
      store,
      execute: async () => {
        executed += 1;
        return { value: 'broken' };
      },
      validate: (value) => (
        value === 'fixed'
          ? { issues: [] }
          : { issues: [{ severity: 'blocking', message: '缺少字段 title' }] }
      ),
      repair: async ({ value, repairIssues }) => {
        repairs += 1;
        assert.equal(value, 'broken');
        assert.match(repairIssues[0]?.message || '', /缺少字段 title/);
        return { value: 'fixed', businessStage: '访谈完成' };
      },
      onState: (state) => { snapshots.push(state); },
      onLog: (message) => { logs.push(message); },
    });

    assert.equal(result.value, 'fixed');
    assert.equal(result.degraded, false);
    assert.equal(executed, 1);
    assert.equal(repairs, 1);
    assert.equal(result.state.status, 'completed');
    assert.equal(result.state.phase, 'completed');
    assert.equal(result.state.business_stage, '访谈完成');
    assert.equal(result.state.repair_rounds, 1);
    assert.equal(result.state.resumable, false);
    const phases = result.state.stages.map((stage) => `${stage.kind}:${stage.status}`);
    assert.deepEqual(phases, [
      'plan:success',
      'execute:success',
      'validate:error',
      'repair:success',
      'validate:success',
      'complete:success',
    ]);
    assert.ok(result.state.stages.every((stage) => typeof stage.duration_ms === 'number'));
    assert.ok(logs.some((line) => line.includes('阶段 2/4：执行')));
    assert.ok(logs.some((line) => line.includes('阶段 3/4：校验输出')));
    assert.ok(logs.some((line) => line.includes('阶段 4/4：修复')));
    assert.ok(logs.some((line) => line.includes('阶段完成')));
    assert.ok(result.state.logs.includes('校验通过。'));

    const saved = store.load(7, 'test-stage-repair');
    assert.equal(saved?.status, 'completed');
    assert.equal(saved?.repair_rounds, 1);
    assert.equal(snapshots.at(-1)?.status, 'completed');
    assert.equal(snapshots.some((state) => state.stages.some((stage) => stage.kind === 'validate' && stage.status === 'error')), true);

    const summary = summarizeAgentV2State(result.state);
    assert.equal(summary.phase, 'completed');
    assert.equal(summary.repair_rounds, 1);
    assert.equal(summary.stages.at(-1)?.kind, 'complete');
  });
});

test('Agent V2：校验持续失败时最多修复 maxRepairRounds 轮并给出明确失败信息', async () => {
  await withTempStore(async (store) => {
    let repairs = 0;
    let validations = 0;
    const run = runAgentV2Task<string>({
      projectId: 7,
      taskType: 'test-max-repair',
      taskId: 'task-2',
      title: '最大修复轮次测试',
      store,
      maxRepairRounds: 2,
      execute: async () => ({ value: 'bad' }),
      validate: () => {
        validations += 1;
        return { issues: [{ severity: 'blocking', message: '输出缺少必需字段' }] };
      },
      repair: async () => {
        repairs += 1;
        return { value: 'still-bad' };
      },
    });
    await assert.rejects(run, /已达到最大修复轮次（2）/);
    assert.equal(repairs, 2);
    assert.equal(validations, 3);
    const failed = store.load(7, 'test-max-repair');
    assert.equal(failed?.status, 'failed');
    assert.equal(failed?.repair_rounds, 2);
    assert.match(failed?.error || '', /最大修复轮次/);
  });
});

test('Agent V2：执行异常触发有限轮诊断，达到最大诊断轮次后停止并回传处理说明', async () => {
  await withTempStore(async (store) => {
    const diagnoseCalls: number[] = [];
    const guidanceSeen: Array<string | undefined> = [];
    let executeCalls = 0;
    const run = runAgentV2Task<string>({
      projectId: 7,
      taskType: 'test-max-diagnose',
      taskId: 'task-3',
      title: '诊断轮次测试',
      store,
      maxDiagnosticRounds: 2,
      execute: async ({ guidance }) => {
        executeCalls += 1;
        guidanceSeen.push(guidance);
        throw new Error('模型调用失败：连接被重置');
      },
      diagnose: async ({ attempt }) => {
        diagnoseCalls.push(attempt);
        return { category: 'guide', cause: '上游连接不稳定', guidance: '先检查输出文件再重试写入' };
      },
    });
    await assert.rejects(run, /已进行 2 次自动诊断/);
    assert.deepEqual(diagnoseCalls, [1, 2]);
    assert.equal(executeCalls, 3);
    assert.match(guidanceSeen[1] || '', /上游连接不稳定/);
    assert.match(guidanceSeen[1] || '', /先检查输出文件再重试写入/);
    const failed = store.load(7, 'test-max-diagnose');
    assert.equal(failed?.status, 'failed');
    assert.equal(failed?.diagnostic_rounds, 2);
    assert.ok(failed?.stages.some((stage) => stage.kind === 'diagnose'));
  });
});

test('Agent V2：Agent 不可用时直接降级到旧流程并标记 degraded', async () => {
  await withTempStore(async (store) => {
    let diagnoseCalls = 0;
    const logs: string[] = [];
    const result = await runAgentV2Task<string>({
      projectId: 7,
      taskType: 'test-fallback',
      taskId: 'task-4',
      title: 'Agent 不可用降级测试',
      store,
      execute: async () => {
        const error = new Error('Agent 正在处理其他任务，请耐心等待') as Error & { code?: string };
        error.code = 'AGENT_BUSY';
        throw error;
      },
      diagnose: async () => {
        diagnoseCalls += 1;
        return { category: 'retry', cause: '不应诊断' };
      },
      fallback: async ({ reason, error }) => {
        assert.equal(reason, 'agent_unavailable');
        assert.match(error.message, /正在处理其他任务/);
        return 'legacy-result';
      },
      onLog: (message) => { logs.push(message); },
    });
    assert.equal(result.value, 'legacy-result');
    assert.equal(result.degraded, true);
    assert.equal(result.state.status, 'completed');
    assert.equal(result.state.phase, 'fallback');
    assert.equal(result.state.degraded, true);
    assert.equal(result.state.fallback_reason, 'agent_unavailable');
    assert.equal(diagnoseCalls, 0);
    assert.ok(logs.some((line) => line.includes('准备降级到旧流程')));
    assert.ok(logs.some((line) => line.includes('已降级到旧流程完成')));
    const saved = store.load(7, 'test-fallback');
    assert.equal(saved?.degraded, true);
    assert.equal(saved?.fallback_reason, 'agent_unavailable');
  });
});

test('Agent V2：取消会中止执行、落盘 cancelled 且不触发降级', async () => {
  await withTempStore(async (store) => {
    const controller = new AbortController();
    let fallbackCalls = 0;
    const run = runAgentV2Task<string>({
      projectId: 7,
      taskType: 'test-cancel',
      taskId: 'task-5',
      title: '取消测试',
      store,
      signal: controller.signal,
      execute: async ({ signal }) => new Promise<never>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
      validate: () => ({ issues: [] }),
      fallback: async () => {
        fallbackCalls += 1;
        return 'should-not-run';
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    const abortReason = new Error('用户取消目录生成') as Error & { code?: string };
    abortReason.code = 'TASK_CANCELLED';
    controller.abort(abortReason);
    await assert.rejects(run, (error: unknown) => {
      assert.match((error as Error).message, /用户取消目录生成/);
      assert.equal((error as { code?: string }).code, 'TASK_CANCELLED');
      return true;
    });
    assert.equal(fallbackCalls, 0);
    const cancelled = store.load(7, 'test-cancel');
    assert.equal(cancelled?.status, 'cancelled');
    assert.equal(cancelled?.error_code, 'TASK_CANCELLED');
    assert.equal(cancelled?.resumable, false);
  });
});

test('Agent V2：重启后从 running 检查点恢复，保留阶段与轮次并继续完成', async () => {
  await withTempStore(async (store) => {
    let interrupted: AgentV2State = createAgentV2State({
      projectId: 9,
      taskType: 'test-resume',
      taskId: 'old-task',
      title: '恢复测试',
      maxRepairRounds: 2,
      maxDiagnosticRounds: 2,
    });
    interrupted = beginAgentV2Stage(interrupted, 'planning', 'plan');
    interrupted = appendLog(interrupted, '上次运行的规划日志');
    interrupted = endAgentV2Stage(interrupted, 'success', '规划完成');
    interrupted = beginAgentV2Stage(interrupted, 'executing', 'execute');
    store.save(interrupted);

    const logs: string[] = [];
    let resumedFlag = false;
    let seenAttempt = 0;
    const result = await runAgentV2Task<string>({
      projectId: 9,
      taskType: 'test-resume',
      taskId: 'new-task',
      title: '恢复测试',
      store,
      execute: async ({ state, resumed }) => {
        resumedFlag = resumed;
        seenAttempt = state.attempt;
        return { value: 'ok' };
      },
      validate: () => ({ issues: [] }),
      onLog: (message) => { logs.push(message); },
    });
    assert.equal(result.value, 'ok');
    assert.equal(result.state.status, 'completed');
    assert.equal(result.state.resumed_count, 1);
    assert.equal(result.state.attempt, 2);
    assert.equal(seenAttempt, 2);
    assert.equal(resumedFlag, true);
    assert.ok(logs.some((line) => line.includes('从“规划”恢复') || line.includes('从“执行”恢复')));
    assert.ok(result.state.logs.includes('上次运行的规划日志'));
    const oldExecuting = result.state.stages.find((stage) => stage.kind === 'execute');
    assert.equal(oldExecuting?.status, 'error');
    assert.equal(oldExecuting?.message, '上次运行中断');
  });
});

test('Agent V2：检查点按项目与任务类型隔离，写入过程不产生半截文件', async () => {
  await withTempStore(async (store, dir) => {
    const state = createAgentV2State({
      projectId: 3,
      taskType: 'global-facts-generation',
      taskId: 'task-iso',
      title: '隔离测试',
    });
    store.save({ ...state, logs: ['项目 3 的日志'] });
    assert.equal(store.load(3, 'global-facts-generation')?.logs[0], '项目 3 的日志');
    assert.equal(store.load(4, 'global-facts-generation'), null);
    assert.equal(store.load(3, 'outline-generation'), null);
    const projectDir = path.join(dir, 'agent-v2', 'project-3');
    const files = await fs.readdir(projectDir);
    assert.deepEqual(files, ['global-facts-generation.json']);
  });
});

test('Agent V2 纯策略：提交策略按进展切换修复方式，最小目标仍失败后停止', () => {
  const policy = createAgentV2SubmissionPolicy();
  assert.deepEqual(policy.inspect({ issues: [] }), { action: 'accept' });
  const issue = { severity: 'blocking' as const, message: '阻塞问题' };
  assert.deepEqual(policy.inspect({ issues: [issue] }), { action: 'repair', mode: 'normal', attempt: 1 });
  assert.deepEqual(policy.inspect({ issues: [issue] }), { action: 'repair', mode: 'change-strategy', attempt: 2 });
  assert.deepEqual(policy.inspect({ issues: [issue] }), { action: 'repair', mode: 'minimum', attempt: 3 });
  assert.deepEqual(policy.inspect({ issues: [issue] }), { action: 'stop' });
});

test('Agent V2 纯策略：阶段空转判定在重复相同问题后触发，可重置', () => {
  const guard = createAgentV2LoopGuard(2);
  assert.equal(guard.inspect({ stage: 'validation', prompt: 'A' }).stalled, false);
  assert.equal(guard.inspect({ stage: 'validation', prompt: 'A' }).stalled, false);
  assert.equal(guard.inspect({ stage: 'validation', prompt: 'A' }).stalled, true);
  guard.restart();
  assert.equal(guard.inspect({ stage: 'validation', prompt: 'A' }).stalled, false);
  assert.equal(guard.inspect({ stage: 'validation', prompt: 'B' }).stalled, false);
});

function appendLog(state: AgentV2State, message: string): AgentV2State {
  return { ...state, logs: [...state.logs, message] };
}
