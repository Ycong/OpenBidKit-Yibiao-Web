// P0-4 目录/全局事实 AI 调整 runner：成功保存、结构非法不保存（回滚）、缺要求与取消。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRunnerContext } from '../types';
import { createOutlineAdjustmentRunner } from './outline-adjustment';
import { createGlobalFactsAdjustmentRunner } from './global-facts-adjustment';

const currentOutlineData = {
  outline: [
    { id: '1', title: '项目概述', description: '项目概述', contentMode: 'ai-generate' },
    { id: '2', title: '技术方案', children: [{ id: '2.1', title: '方案设计', contentMode: 'ai-generate' }] },
  ],
  project_name: '示例项目',
};

const currentFacts = [
  { id: 'g1', title: '公司概况', content: 'A', updated_at: '2026-01-01T00:00:00.000Z' },
  { id: 'g2', title: '人员配置', content: 'B', updated_at: '2026-01-01T00:00:00.000Z' },
];

function makeContext(overrides: { aborted?: boolean; payload?: Record<string, unknown>; requestJson?: (request: Record<string, unknown>) => Promise<unknown> } = {}) {
  const updates: Array<Record<string, any>> = [];
  const requests: Record<string, unknown>[] = [];
  const controller = new AbortController();
  if (overrides.aborted) controller.abort(new Error('任务已取消'));
  const ctx = {
    projectId: 7,
    prisma: {} as never,
    aiService: {
      requestJson: async (request: Record<string, unknown>) => {
        requests.push(request);
        return overrides.requestJson ? overrides.requestJson(request) : { ok: true };
      },
      chat: async () => '',
    } as never,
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
  return { ctx, updates, requests };
}

test('目录调整 runner：结构校验通过后保存整树并写入 adjustment stats', async () => {
  const saved: unknown[] = [];
  const { ctx, updates, requests } = makeContext({
    payload: { requirement: '给项目概述增加建设目标子节点' },
    requestJson: async () => ({
      summary: '在项目概述下新增建设目标',
      outline: [
        { id: '1', title: '项目概述', children: [{ id: null, title: '建设目标' }] },
        { id: '2', title: '技术方案' },
      ],
    }),
  });
  const runner = createOutlineAdjustmentRunner({
    loadPlan: async () => ({ outlineData: currentOutlineData }),
    saveOutline: async (_projectId, payload) => {
      saved.push(payload);
      return {};
    },
  });
  await runner(ctx);
  assert.equal(saved.length, 1);
  const payload = saved[0] as { outlineData: { outline: Array<{ id: string; children?: Array<{ id: string }> }> }; reason: string };
  assert.equal(payload.reason, 'replace');
  assert.deepEqual(payload.outlineData.outline.map((item) => item.id), ['1', '2']);
  assert.equal(payload.outlineData.outline[0].children?.[0]?.id, '1.1');
  const last = updates.at(-1);
  assert.equal(last?.status, 'success');
  assert.equal(last?.progress, 100);
  assert.match(String(last?.logs?.at(-1) || ''), /目录 AI 调整完成/);
  const adjustment = (last?.stats as { adjustment?: Record<string, unknown> })?.adjustment;
  assert.equal(adjustment?.summary, '在项目概述下新增建设目标');
  assert.equal(adjustment?.added, 1);
  assert.equal(requests.length, 1);
});

test('目录调整 runner：结构非法时抛错且不保存（自动回滚）', async () => {
  const saved: unknown[] = [];
  const { ctx, updates } = makeContext({
    payload: { requirement: '随便改改' },
    requestJson: async () => ({ outline: [{ id: '999', title: '未知节点' }] }),
  });
  const runner = createOutlineAdjustmentRunner({
    loadPlan: async () => ({ outlineData: currentOutlineData }),
    saveOutline: async (_projectId, payload) => {
      saved.push(payload);
      return {};
    },
  });
  await assert.rejects(() => runner(ctx), /未知节点 id/);
  assert.equal(saved.length, 0);
  assert.equal(updates.some((item) => item.status === 'success'), false);
});

test('目录调整 runner：缺少调整要求或没有目录时拒绝；取消后不调用 AI', async () => {
  let loaded = 0;
  const missing = createOutlineAdjustmentRunner({ loadPlan: async () => { loaded += 1; return { outlineData: currentOutlineData }; } });
  await assert.rejects(() => missing(makeContext({ payload: {} }).ctx), /调整要求不能为空/);
  assert.equal(loaded, 0);

  const empty = createOutlineAdjustmentRunner({ loadPlan: async () => ({ outlineData: null }) });
  await assert.rejects(() => empty(makeContext({ payload: { requirement: '调整' } }).ctx), /没有可调整的目录/);

  let requested = 0;
  const cancelled = createOutlineAdjustmentRunner({ loadPlan: async () => ({ outlineData: currentOutlineData }) });
  await assert.rejects(
    () => cancelled(makeContext({
      payload: { requirement: '调整' },
      aborted: true,
      requestJson: async () => { requested += 1; return {}; },
    }).ctx),
    /任务已取消/,
  );
  assert.equal(requested, 0);
});

test('全局事实调整 runner：结构校验通过后保存整组并写入 adjustment stats', async () => {
  const saved: unknown[] = [];
  const { ctx, updates } = makeContext({
    payload: { requirement: '把公司概况改为 A2 并新增一条资质说明' },
    requestJson: async () => ({
      summary: '更新公司概况并新增资质说明',
      groups: [
        { id: 'g1', title: '公司概况', content: 'A2' },
        { id: null, title: '资质说明', content: '具备相关资质' },
      ],
    }),
  });
  const runner = createGlobalFactsAdjustmentRunner({
    loadPlan: async () => ({ globalFacts: currentFacts }),
    saveGlobalFacts: async (_projectId, globalFacts) => {
      saved.push(globalFacts);
      return {};
    },
  });
  await runner(ctx);
  assert.equal(saved.length, 1);
  const groups = saved[0] as Array<{ id: string; title: string }>;
  assert.equal(groups.length, 2);
  assert.equal(groups[0].title, '公司概况');
  assert.equal(groups[1].title, '资质说明');
  const last = updates.at(-1);
  assert.equal(last?.status, 'success');
  const adjustment = (last?.stats as { adjustment?: Record<string, unknown> })?.adjustment;
  assert.equal(adjustment?.added, 1);
  assert.equal(adjustment?.removed, 1);
  assert.equal(adjustment?.modified, 1);
});

test('全局事实调整 runner：结构非法不保存；缺要求/没有事实时拒绝', async () => {
  const saved: unknown[] = [];
  const { ctx, updates } = makeContext({
    payload: { requirement: '调整' },
    requestJson: async () => ({ groups: [{ id: 'g1', title: '', content: 'x' }] }),
  });
  const runner = createGlobalFactsAdjustmentRunner({
    loadPlan: async () => ({ globalFacts: currentFacts }),
    saveGlobalFacts: async (_projectId, globalFacts) => {
      saved.push(globalFacts);
      return {};
    },
  });
  await assert.rejects(() => runner(ctx), /缺少标题/);
  assert.equal(saved.length, 0);
  assert.equal(updates.some((item) => item.status === 'success'), false);

  const missing = createGlobalFactsAdjustmentRunner({ loadPlan: async () => ({ globalFacts: currentFacts }) });
  await assert.rejects(() => missing(makeContext({ payload: {} }).ctx), /调整要求不能为空/);

  const empty = createGlobalFactsAdjustmentRunner({ loadPlan: async () => ({ globalFacts: [] }) });
  await assert.rejects(() => empty(makeContext({ payload: { requirement: '调整' } }).ctx), /没有可调整的全局事实/);
});
