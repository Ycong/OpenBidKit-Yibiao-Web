// P0-3 自动预填 runner：进度/成功态 stats 落盘与取消行为（注入假输入与假执行器）。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRunnerContext } from '../types';
import { createTaskCancelledError } from '../utils/taskProgress';
import { createBidTemplateAutoFillRunner } from './bid-template-auto-fill';

function makeContext(overrides: { aborted?: boolean } = {}) {
  const updates: Array<Record<string, any>> = [];
  const controller = new AbortController();
  if (overrides.aborted) controller.abort(new Error('任务已取消'));
  const ctx = {
    projectId: 7,
    prisma: {} as never,
    aiService: { requestJson: async () => ({ suggestions: [] }), chat: async () => '' } as never,
    agentService: undefined,
    workspaceStore: {},
    knowledgeBaseService: {},
    config: {},
    updateTask: async (partial: Record<string, unknown>) => {
      updates.push({ ...partial });
      return partial as never;
    },
    payload: {},
    taskControl: {
      queueScopeId: 'q',
      pauseRequested: false,
      isPauseRequested: () => false,
      requestPause: async () => ({} as never),
      signal: controller.signal,
    },
    previousState: {},
  } as unknown as TaskRunnerContext;
  return { ctx, updates };
}

const fakeResult = {
  ok: true as const,
  suggestions: [
    { id: 'f1', name: '项目名称', kind: 'text' as const, action: 'value' as const, confidence: 0.9, needsReview: false, fill: { id: 'f1', value: '示例项目' }, evidence: [{ source: 'project', quote: '示例项目' }] },
  ],
  summary: { candidates: 1, suggested: 1, blank: 0, needsReview: 0, skippedExisting: 0, batches: 1 },
  warnings: [],
  generatedAt: '2026-01-01T00:00:00.000Z',
};

test('自动预填 runner：成功时把建议写入任务 stats 并落成功态', async () => {
  const { ctx, updates } = makeContext();
  const runner = createBidTemplateAutoFillRunner({
    loadInput: async () => ({ fields: [{ id: 'f1', name: '项目名称' }], existingValues: {}, context: { project: {} } }),
    runAutoFill: async () => fakeResult,
  });
  await runner(ctx);
  const last = updates.at(-1);
  assert.equal(last?.status, 'success');
  assert.equal(last?.progress, 100);
  assert.match(String(last?.logs?.at(-1) || ''), /1 个候选.*1 个可回填.*0 个留空.*0 个待人工核对/);
  const stats = last?.stats as { suggestions?: unknown[]; summary?: { suggested?: number } };
  assert.equal(stats.suggestions?.length, 1);
  assert.equal(stats.summary?.suggested, 1);
  assert.ok(updates.some((item) => item.status === 'running'));
});

test('自动预填 runner：取消信号触发后不落成功态', async () => {
  const { ctx, updates } = makeContext({ aborted: true });
  const runner = createBidTemplateAutoFillRunner({
    loadInput: async () => ({ fields: [{ id: 'f1', name: '项目名称' }], existingValues: {}, context: { project: {} } }),
    runAutoFill: async (_input, deps) => {
      if (deps.shouldCancel?.()) throw createTaskCancelledError();
      return fakeResult;
    },
  });
  await assert.rejects(() => runner(ctx), /任务已取消/);
  assert.equal(updates.some((item) => item.status === 'success'), false);
});
