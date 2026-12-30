// P0-2：商务模板抽取 / 规则表编制 runner 的阶段进度、成功与取消行为（注入假服务）。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRunnerContext } from '../types';
import { createTaskCancelledError } from '../utils/taskProgress';
import { createBidTemplateExtractionRunner } from './bid-template-extraction';
import { createBidTemplateRuleTablesRunner } from './bid-template-rule-tables';

function makeContext(overrides: { aborted?: boolean } = {}) {
  const updates: Array<Record<string, any>> = [];
  const controller = new AbortController();
  if (overrides.aborted) controller.abort(new Error('任务已取消'));
  const ctx = {
    projectId: 7,
    prisma: {} as never,
    aiService: { requestJson: async () => ({ ok: true }), chat: async () => '' } as never,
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
  return { ctx, updates, controller };
}

test('商务模板抽取 runner：转发阶段进度并落成功态', async () => {
  const updates: Array<Record<string, any>> = [];
  const progressEvents: Array<[string, number]> = [];
  const runner = createBidTemplateExtractionRunner({
    createService: () => ({
      extractBidTemplate: (async (_projectId: number, options: any) => {
        options.onProgress?.('已定位 3 个商务章节', 20);
        progressEvents.push(['定位完成', 20]);
        await options.requestJson?.({ messages: [] });
        options.onProgress?.('商务模板抽取完成', 100);
        return { ok: true, meta: {}, fieldCount: 12, candidateCount: 20, classificationSource: 'ai', candidates: [] };
      }) as never,
    }),
  });
  const { ctx } = makeContext();
  ctx.updateTask = async (partial: Record<string, unknown>) => {
    updates.push({ ...partial });
    return partial as never;
  };
  await runner(ctx);
  const last = updates.at(-1);
  assert.equal(last?.status, 'success');
  assert.equal(last?.progress, 100);
  assert.ok(Array.isArray(last?.logs) && last!.logs.some((line: string) => line.includes('扫描 20 个候选字段')));
  assert.ok(updates.some((item) => item.progress === 20));
  assert.equal(progressEvents.length, 1);
});

test('商务模板抽取 runner：取消信号触发后不落成功态', async () => {
  const updates: Array<Record<string, any>> = [];
  const runner = createBidTemplateExtractionRunner({
    createService: () => ({
      extractBidTemplate: (async (_projectId: number, options: any) => {
        if (options.shouldCancel?.()) throw createTaskCancelledError();
        return { ok: true, meta: {}, fieldCount: 0, candidateCount: 0, classificationSource: 'none', candidates: [] };
      }) as never,
    }),
  });
  const { ctx } = makeContext({ aborted: true });
  ctx.updateTask = async (partial: Record<string, unknown>) => {
    updates.push({ ...partial });
    return partial as never;
  };
  await assert.rejects(() => runner(ctx), /任务已取消/);
  assert.equal(updates.some((item) => item.status === 'success'), false);
});

test('商务模板抽取 runner：透传人工选源映射（sourceSelections/source_selections）', async () => {
  let received: Record<string, string> | undefined;
  const runner = createBidTemplateExtractionRunner({
    createService: () => ({
      extractBidTemplate: (async (_projectId: number, options: any) => {
        received = options.sourceSelections;
        return { ok: true, meta: {}, fieldCount: 0, candidateCount: 0, classificationSource: 'none', candidates: [] };
      }) as never,
    }),
  });
  const { ctx } = makeContext();
  ctx.payload = { source_selections: { '1': 'technical-plan/tender-originals/b.docx' } };
  await runner(ctx);
  assert.deepEqual(received, { '1': 'technical-plan/tender-originals/b.docx' });
});

test('规则表编制 runner：记录表格数与修复轮数并落成功态', async () => {
  const updates: Array<Record<string, any>> = [];
  const progressEvents: Array<[string, number]> = [];
  const runner = createBidTemplateRuleTablesRunner({
    createService: () => ({
      generateBidTemplateRuleTables: (async (_projectId: number, options: any) => {
        options.onProgress?.('正在回填 Word 并校验规则表', 75);
        progressEvents.push(['校验', 75]);
        await options.requestJson?.({ messages: [] });
        return {
          ok: true,
          ruleTables: [],
          tableCount: 2,
          rowCount: 9,
          unresolved: [],
          warnings: [],
          repairRounds: 1,
        };
      }) as never,
    }),
  });
  const { ctx } = makeContext();
  ctx.updateTask = async (partial: Record<string, unknown>) => {
    updates.push({ ...partial });
    return partial as never;
  };
  await runner(ctx);
  const last = updates.at(-1);
  assert.equal(last?.status, 'success');
  assert.equal(last?.progress, 100);
  assert.ok(last?.logs.some((line: string) => line.includes('2 张表、9 行')));
  assert.equal((last?.stats as Record<string, unknown>)?.repairRounds, 1);
  assert.ok(updates.some((item) => item.progress === 75));
  assert.equal(progressEvents.length, 1);
});

test('规则表编制 runner：取消后不落成功态', async () => {
  const updates: Array<Record<string, any>> = [];
  const runner = createBidTemplateRuleTablesRunner({
    createService: () => ({
      generateBidTemplateRuleTables: (async (_projectId: number, options: any) => {
        if (options.shouldCancel?.()) throw createTaskCancelledError();
        return { ok: true, ruleTables: [], tableCount: 0, rowCount: 0, unresolved: [], warnings: [], repairRounds: 0 };
      }) as never,
    }),
  });
  const { ctx } = makeContext({ aborted: true });
  ctx.updateTask = async (partial: Record<string, unknown>) => {
    updates.push({ ...partial });
    return partial as never;
  };
  await assert.rejects(() => runner(ctx), /任务已取消/);
  assert.equal(updates.some((item) => item.status === 'success'), false);
});
