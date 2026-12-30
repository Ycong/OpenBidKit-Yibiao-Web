// P0-2：商务表格生成 runner 的逐项生成、指定章节过滤与取消行为。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRunnerContext } from '../types';
import { executeBusinessTablesGeneration } from './business-tables-generation';

const TABLE_MARKDOWN = '| 项目 | 内容 |\n| --- | --- |\n| 名称 | 示例 |';

function makeContext(overrides: { aborted?: boolean; payload?: Record<string, unknown> } = {}) {
  const updates: Array<Record<string, any>> = [];
  const controller = new AbortController();
  if (overrides.aborted) controller.abort(new Error('任务已取消'));
  const ctx = {
    projectId: 7,
    prisma: {} as never,
    aiService: { chat: async () => TABLE_MARKDOWN } as never,
    agentService: undefined,
    workspaceStore: {},
    knowledgeBaseService: {},
    config: {},
    updateTask: async (partial: Record<string, unknown>) => {
      updates.push({ ...partial });
      return partial as never;
    },
    payload: overrides.payload || {},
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

function makePlan() {
  return {
    projectOverview: '项目概述',
    techRequirements: '技术要求',
    bidAnalysisTasks: {},
    globalFacts: [],
    bidSectionMode: 'single',
    tenderFile: { selectedSectionTitle: '第一标段' },
    outlineData: {
      outline: [
        { id: 'b1', title: '开标一览表', contentMode: 'bid-opening-summary' },
        { id: 'b2', title: '分项报价表', contentMode: 'itemized-pricing' },
        { id: 't1', title: '技术方案', contentMode: 'ai-generate' },
      ],
    },
  };
}

test('商务表格生成 runner：按目录生成全部商务表格并逐项上报进度', async () => {
  const saved: Array<{ nodeId: string; content: string }> = [];
  const { ctx, updates } = makeContext();
  await executeBusinessTablesGeneration(ctx, {
    loadPlan: async () => makePlan(),
    saveChapterContent: async (_projectId, patch) => {
      saved.push(patch);
      return { ok: true };
    },
    chat: async () => TABLE_MARKDOWN,
  });
  assert.deepEqual(saved.map((item) => item.nodeId), ['b1', 'b2']);
  assert.match(saved[0].content, /\| 项目 \| 内容 \|/);
  const last = updates.at(-1);
  assert.equal(last?.status, 'success');
  assert.equal(last?.progress, 100);
  assert.deepEqual((last?.stats as { generated?: string[] })?.generated, ['b1', 'b2']);
  // 逐项进度：开始、10、逐项阶段、完成
  assert.ok(updates.some((item) => typeof item.progress === 'number' && item.progress > 10 && item.progress < 100));
});

test('商务表格生成 runner：仅生成 itemId/itemIds 指定章节', async () => {
  const saved: string[] = [];
  const { ctx } = makeContext({ payload: { itemIds: ['b2'] } });
  await executeBusinessTablesGeneration(ctx, {
    loadPlan: async () => makePlan(),
    saveChapterContent: async (_projectId, patch) => {
      saved.push(patch.nodeId);
      return { ok: true };
    },
    chat: async () => TABLE_MARKDOWN,
  });
  assert.deepEqual(saved, ['b2']);
});

test('商务表格生成 runner：无目标章节时报错', async () => {
  const { ctx } = makeContext();
  await assert.rejects(
    () => executeBusinessTablesGeneration(ctx, {
      loadPlan: async () => ({
        outlineData: { outline: [{ id: 't1', title: '技术方案', contentMode: 'ai-generate' }] },
      }),
      saveChapterContent: async () => ({}),
      chat: async () => TABLE_MARKDOWN,
    }),
    /没有可自动生成的商务表格/,
  );
});

test('商务表格生成 runner：取消信号触发后不落成功态', async () => {
  const { ctx, updates } = makeContext({ aborted: true });
  await assert.rejects(() => executeBusinessTablesGeneration(ctx, {
    loadPlan: async () => makePlan(),
    saveChapterContent: async () => ({}),
    chat: async () => TABLE_MARKDOWN,
  }), /任务已取消/);
  assert.equal(updates.some((item) => item.status === 'success'), false);
});
