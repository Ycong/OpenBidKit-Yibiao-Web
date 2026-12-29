import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRunnerContext } from '../types';
import {
  runBidSectionAutoPreparation,
  runBidSectionExtractionTask,
} from './bid-section-extraction';

const MULTI_MARKDOWN = '本项目共划分为两个标段：\n一标段：设备采购；\n二标段：安装调试。';
const SINGLE_MARKDOWN = '本项目不划分标段，仅有一个投标范围。';

interface FakeStoreState {
  bidSectionMode: string;
  bidSectionAutoEnabled: boolean;
  bidSectionAutoMode: string | null;
  bidSections: unknown[];
  bidSectionExtractionStatus: string;
  bidSectionExtractionError?: string | null;
  selectedSectionId: string | null;
  tenderFile: { originalContentHash: string } | null;
  [key: string]: unknown;
}

function createFakeStore(markdown: string, overrides: Partial<FakeStoreState> = {}) {
  let state: FakeStoreState = {
    bidSectionMode: 'single',
    bidSectionAutoEnabled: true,
    bidSectionAutoMode: null,
    bidSections: [],
    bidSectionExtractionStatus: 'idle',
    bidSectionExtractionError: null,
    selectedSectionId: null,
    tenderFile: { originalContentHash: 'hash-1' },
    ...overrides,
  };
  const updates: Record<string, unknown>[] = [];
  return {
    updates,
    getState: () => state,
    readOriginalTenderMarkdown: async () => markdown,
    readTenderMarkdown: async () => markdown,
    loadTechnicalPlan: async () => state,
    prepareBidSectionExtraction: async () => {
      state = {
        ...state,
        bidSectionMode: 'multiple',
        bidSections: [],
        bidSectionExtractionStatus: 'running',
        bidSectionExtractionError: null,
        selectedSectionId: null,
      };
      return state;
    },
    updateTechnicalPlan: async (partial: Record<string, unknown>) => {
      updates.push(partial);
      state = { ...state, ...partial } as FakeStoreState;
      return state;
    },
  };
}

function createFakeTask() {
  let task: Record<string, unknown> = {
    task_id: 'task-1',
    type: 'bid-section-extraction',
    status: 'running',
    progress: 0,
    logs: [] as string[],
    started_at: '2026-12-29T00:00:00.000Z',
    updated_at: '2026-12-29T00:00:00.000Z',
    pause_requested: false,
  };
  const updateTask = async (partial: Record<string, unknown>) => {
    task = { ...task, ...partial, updated_at: '2026-12-29T00:00:01.000Z' };
    return task as never;
  };
  return { updateTask, getTask: () => task };
}

function sectionAnswer() {
  return {
    sections: [
      {
        title: '一标段',
        index: 1,
        unit: '标段',
        headLine: '一标段：设备采购',
        description: '设备采购',
        includeRanges: [{ startLine: 1, endLine: 2, reason: '一标段范围' }],
        evidence: ['一标段：设备采购'],
      },
      {
        title: '二标段',
        index: 2,
        unit: '标段',
        headLine: '二标段：安装调试',
        description: '安装调试',
        includeRanges: [{ startLine: 2, endLine: 3, reason: '二标段范围' }],
        evidence: ['二标段：安装调试'],
      },
    ],
  };
}

function makeCtx(store: ReturnType<typeof createFakeStore>, updateTask: ReturnType<typeof createFakeTask>['updateTask'], aiService: Record<string, unknown>): TaskRunnerContext {
  return {
    workspaceStore: store,
    aiService,
    updateTask,
    payload: {},
    config: {},
  } as unknown as TaskRunnerContext;
}

test('自动判定为单标段：写回 autoMode/bidSectionMode，不触发清单提取', async () => {
  delete process.env.JEV_API_KEY;
  const store = createFakeStore(SINGLE_MARKDOWN);
  const fakeTask = createFakeTask();
  let extractionCalls = 0;
  const aiService = {
    getConfig: () => ({}),
    requestJson: async () => ({ has_multiple: false }),
    collectJsonResponse: async () => {
      extractionCalls += 1;
      return sectionAnswer();
    },
  };
  await runBidSectionAutoPreparation(makeCtx(store, fakeTask.updateTask, aiService));
  const state = store.getState();
  assert.equal(state.bidSectionAutoMode, 'single');
  assert.equal(state.bidSectionMode, 'single');
  assert.equal(extractionCalls, 0);
  assert.equal(fakeTask.getTask().status, 'success');
  assert.ok(store.updates.some((update) => update.bidSectionAutoMode === 'single'));
  assert.ok(String((fakeTask.getTask().logs as string[]).join('\n')).includes('已识别为单标段'));
});

test('自动判定为多标段：继续执行 AI 标段提取并写入清单', async () => {
  delete process.env.JEV_API_KEY;
  const store = createFakeStore(MULTI_MARKDOWN);
  const fakeTask = createFakeTask();
  const prompts: string[] = [];
  const aiService = {
    getConfig: () => ({ jev_api_key: 'jev-key' }),
    requestJevNoul: async () => 0.93,
    requestJson: async () => {
      throw new Error('Jev 已判多标段，不应调用文本模型');
    },
    collectJsonResponse: async (request: { messages: Array<{ content: string }> }) => {
      prompts.push(request.messages[1]?.content || '');
      return sectionAnswer();
    },
  };
  await runBidSectionAutoPreparation(makeCtx(store, fakeTask.updateTask, aiService));
  const state = store.getState();
  assert.equal(state.bidSectionAutoMode, 'multiple');
  assert.equal(state.bidSectionMode, 'multiple');
  assert.equal(state.bidSectionExtractionStatus, 'success');
  assert.equal((state.bidSections as unknown[]).length, 2);
  assert.equal(prompts.length, 1);
  assert.ok(fakeTask.getTask().status === 'success' || store.getState().bidSectionExtractionStatus === 'success');
  assert.ok(store.updates.some((update) => update.bidSectionMode === 'multiple' && Array.isArray(update.bidSections)));
});

test('AI 判定不可用时回退确定性正则，仍能识别多标段并完成提取', async () => {
  delete process.env.JEV_API_KEY;
  // 关键点：detectBidSectionMode 的文本模型请求失败 => 本地正则识别出多标段 => 继续提取。
  const store = createFakeStore(MULTI_MARKDOWN);
  const fakeTask = createFakeTask();
  let extractionCalls = 0;
  const aiService = {
    getConfig: () => ({}),
    requestJson: async () => {
      throw new Error('请先在设置中配置文本模型 Base URL');
    },
    collectJsonResponse: async () => {
      extractionCalls += 1;
      return sectionAnswer();
    },
  };
  await runBidSectionAutoPreparation(makeCtx(store, fakeTask.updateTask, aiService));
  const state = store.getState();
  assert.equal(state.bidSectionAutoMode, 'multiple');
  assert.equal(extractionCalls, 1);
  assert.equal((state.bidSections as unknown[]).length, 2);
  assert.equal(state.bidSectionExtractionStatus, 'success');
  const stats = fakeTask.getTask().stats as { bidSectionDetection?: { source?: string; warnings?: string[] } } | undefined;
  assert.equal(stats?.bidSectionDetection?.source, 'regex');
  assert.ok((stats?.bidSectionDetection?.warnings || []).some((line) => /回退本地确定性规则/.test(line)));
});

test('手动多标段且清单未就绪：跳过自动判定，直接执行 AI 提取', async () => {
  const store = createFakeStore(MULTI_MARKDOWN, { bidSectionAutoEnabled: false, bidSectionMode: 'multiple' });
  const fakeTask = createFakeTask();
  let detectionCalls = 0;
  let extractionCalls = 0;
  const aiService = {
    getConfig: () => ({}),
    requestJevNoul: async () => {
      detectionCalls += 1;
      return 0.9;
    },
    requestJson: async () => {
      detectionCalls += 1;
      return { has_multiple: true };
    },
    collectJsonResponse: async () => {
      extractionCalls += 1;
      return sectionAnswer();
    },
  };
  await runBidSectionAutoPreparation(makeCtx(store, fakeTask.updateTask, aiService));
  assert.equal(detectionCalls, 0);
  assert.equal(extractionCalls, 1);
  assert.equal(store.getState().bidSectionExtractionStatus, 'success');
  assert.equal((store.getState().bidSections as unknown[]).length, 2);
});

test('原有 runner：手工提取失败时保存 error 状态且不抛出', async () => {
  const store = createFakeStore(MULTI_MARKDOWN, { bidSectionAutoEnabled: false, bidSectionMode: 'multiple' });
  const fakeTask = createFakeTask();
  const aiService = {
    getConfig: () => ({}),
    collectJsonResponse: async () => {
      throw new Error('AI 不可用');
    },
  };
  await runBidSectionExtractionTask(makeCtx(store, fakeTask.updateTask, aiService));
  const state = store.getState();
  assert.equal(state.bidSectionExtractionStatus, 'error');
  assert.match(String(state.bidSectionExtractionError || ''), /AI 不可用/);
  assert.equal(fakeTask.getTask().status, 'error');
});
