// P1-1 查重 runner：小节回写、最终任务状态、跳过已完成逻辑（注入假流水线，不启动 worker）。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRunnerContext } from '../types';
import { createSignature } from '../utils/duplicateAnalysisHelpers';
import { createDuplicateAnalysisRunner } from './duplicate-analysis';

function makeContext(payload: Record<string, unknown>) {
  let state: Record<string, any> = {};
  const updates: Array<Record<string, any>> = [];
  const store = {
    loadDuplicateCheck: async () => state,
    updateDuplicateCheck: async (partial: Record<string, any>) => {
      state = { ...state, ...partial };
      return state;
    },
  };
  const updateTask = async (partial: Record<string, any>, shouldPersist?: unknown) => {
    const task = { ...(state.analysisTask || { task_id: 'task-1' }), ...partial };
    updates.push(task);
    if (shouldPersist) state = { ...state, analysisTask: task };
    return task;
  };
  const ctx = {
    projectId: 1,
    prisma: {} as never,
    aiService: {} as never,
    agentService: undefined,
    workspaceStore: store,
    knowledgeBaseService: {},
    config: {},
    updateTask,
    payload,
    taskControl: { queueScopeId: 'q', pauseRequested: false, isPauseRequested: () => false, requestPause: async () => ({} as never), signal: new AbortController().signal },
    previousState: {},
  } as unknown as TaskRunnerContext;
  return { ctx, state: () => state, updates };
}

const payload = {
  bidFiles: [{ file_path: 'bids/a.md', file_name: 'a.md', extension: '.md' }, { file_path: 'bids/b.md', file_name: 'b.md', extension: '.md' }],
  tenderFiles: [],
};

test('查重 runner：Worker 小节进度回写 store 并落最终成功态', async () => {
  const { ctx, state, updates } = makeContext(payload);
  const signals: Array<AbortSignal | undefined> = [];
  const runner = createDuplicateAnalysisRunner({
    runPipeline: async (options) => {
      signals.push(options.signal);
      assert.match(options.input.workspaceDir, /1\/workspace$/);
      await options.onSection('metadataAnalysis', { status: 'success', progress: 100, message: '元数据分析完成' });
      await options.onSection('contentAnalysis', { status: 'success', progress: 100, message: '正文比对完成' });
      return 'success';
    },
  });
  await runner(ctx);
  assert.equal(signals.length, 1);
  assert.ok(signals[0] instanceof AbortSignal);
  assert.equal(state().metadataAnalysis?.status, 'success');
  assert.equal(state().contentAnalysis?.status, 'success');
  assert.equal(state().analysisTask?.status, 'success');
  assert.equal(state().metadataAnalysis?.message, '元数据分析完成');
  assert.ok(updates.some((task) => Array.isArray(task.logs) && task.logs.length > 0));
});

test('查重 runner：流水线部分失败时最终任务为 error', async () => {
  const { ctx, state } = makeContext(payload);
  const runner = createDuplicateAnalysisRunner({
    runPipeline: async (options) => {
      await options.onSection('metadataAnalysis', { status: 'error', progress: 100, message: '部分文件分析失败' });
      return 'error';
    },
  });
  await runner(ctx);
  assert.equal(state().analysisTask?.status, 'error');
  assert.match(String(state().analysisTask?.logs?.[0] || ''), /部分结果失败/);
});

test('查重 runner：四小节均成功且签名一致时跳过流水线', async () => {
  const signature = createSignature(payload);
  const { ctx, state, updates } = makeContext(payload);
  const skippedState = {
    tenderFile: null,
    tenderFiles: [],
    bidFiles: payload.bidFiles,
    metadataAnalysis: { signature, status: 'success' },
    outlineAnalysis: { signature, status: 'success' },
    contentAnalysis: { signature, status: 'success' },
    imageAnalysis: { signature, status: 'success' },
  };
  await (ctx.workspaceStore as { updateDuplicateCheck: (partial: Record<string, unknown>) => Promise<unknown> }).updateDuplicateCheck(skippedState);
  let called = 0;
  const runner = createDuplicateAnalysisRunner({
    runPipeline: async () => {
      called += 1;
      return 'success';
    },
  });
  await runner(ctx);
  assert.equal(called, 0);
  assert.equal(state().analysisTask?.status, 'success');
  assert.match(String(updates.at(-1)?.logs?.[0] || ''), /无需重复分析/);
});

test('查重 runner：取消/流水线抛错时未完成小节写入 error 并继续向上抛出', async () => {
  const { ctx, state } = makeContext(payload);
  const runner = createDuplicateAnalysisRunner({
    runPipeline: async (options) => {
      await options.onSection('metadataAnalysis', { status: 'success', progress: 100, message: '元数据分析完成' });
      throw Object.assign(new Error('用户取消标书查重分析任务'), { code: 'TASK_CANCELLED' });
    },
  });
  await assert.rejects(() => runner(ctx), /用户取消标书查重分析任务/);
  assert.equal(state().metadataAnalysis?.status, 'success');
  assert.equal(state().outlineAnalysis?.status, 'error');
  assert.equal(state().contentAnalysis?.status, 'error');
  assert.equal(state().imageAnalysis?.status, 'error');
  assert.match(String(state().outlineAnalysis?.message || ''), /用户取消/);
});

test('查重 runner：取消时嵌套的正文/元数据提取子状态一并收尾为 error', async () => {
  const { ctx, state } = makeContext(payload);
  const runner = createDuplicateAnalysisRunner({
    runPipeline: async (options) => {
      await options.onSection('metadataAnalysis', {
        status: 'running',
        progress: 20,
        message: '正在提取',
        contentExtraction: { status: 'running', completed: 0, total: 2 },
        metadataExtraction: { status: 'pending', completed: 0, total: 2 },
      } as never);
      throw Object.assign(new Error('用户取消标书查重分析任务'), { code: 'TASK_CANCELLED' });
    },
  });
  await assert.rejects(() => runner(ctx), /用户取消标书查重分析任务/);
  assert.equal(state().metadataAnalysis?.status, 'error');
  assert.equal(state().metadataAnalysis?.contentExtraction?.status, 'error');
  assert.equal(state().metadataAnalysis?.metadataExtraction?.status, 'error');
});
