import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskService } from './service';

delete process.env.JEV_API_KEY;

const MULTI_MARKDOWN = '本项目共划分为两个标段：\n一标段：设备采购；\n二标段：安装调试。';
const SINGLE_MARKDOWN = '本项目不划分标段，仅有一个投标范围。';

function sectionAnswer() {
  return {
    sections: [
      { title: '一标段', index: 1, unit: '标段', headLine: '一标段：设备采购', description: '设备采购', includeRanges: [{ startLine: 1, endLine: 2 }], evidence: ['一标段：设备采购'] },
      { title: '二标段', index: 2, unit: '标段', headLine: '二标段：安装调试', description: '安装调试', includeRanges: [{ startLine: 2, endLine: 3 }], evidence: ['二标段：安装调试'] },
    ],
  };
}

interface HarnessOptions {
  markdown: string;
  autoEnabled: boolean;
  mode: 'single' | 'multiple';
  autoMode?: 'single' | 'multiple' | null;
  textAnswer?: (request: Record<string, unknown>) => Promise<unknown>;
  collectAnswer?: (request: Record<string, unknown>) => Promise<unknown>;
}

function createHarness(options: HarnessOptions) {
  let state: Record<string, unknown> = {
    bidSectionMode: options.mode,
    bidSectionAutoEnabled: options.autoEnabled,
    bidSectionAutoMode: options.autoMode ?? null,
    bidSections: [],
    bidSectionExtractionStatus: 'idle',
    bidSectionExtractionError: null,
    selectedSectionId: null,
    selectedSectionTitle: null,
    bidSectionExtractionTask: undefined,
    bidAnalysisTask: undefined,
    tenderFile: { originalContentHash: 'hash-1', selectedSectionId: null, selectedSectionTitle: null },
  };
  const analysisPayloads: Record<string, unknown>[] = [];
  const technicalPlanStore = {
    loadTechnicalPlan: async (_projectId: number) => ({ ...state }),
    updateTechnicalPlan: async (_projectId: number, partial: Record<string, unknown>) => {
      state = { ...state, ...partial };
      return { ...state };
    },
    readTenderMarkdown: async (_projectId: number) => options.markdown,
    readOriginalTenderMarkdown: async (_projectId: number) => options.markdown,
    readOriginalPlanMarkdown: async (_projectId: number) => '',
    prepareBidSectionExtraction: async (_projectId: number) => {
      state = {
        ...state,
        bidSectionMode: 'multiple',
        bidSections: [],
        bidSectionExtractionStatus: 'running',
        bidSectionExtractionError: null,
        selectedSectionId: null,
        selectedSectionTitle: null,
      };
      return { ...state };
    },
    saveBidSectionMode: async (_projectId: number, mode: string) => {
      if (state.bidSectionMode !== mode) {
        state = {
          ...state,
          bidSectionMode: mode,
          bidSections: [],
          bidSectionExtractionStatus: 'idle',
          bidSectionExtractionError: null,
          selectedSectionId: null,
          selectedSectionTitle: null,
        };
      }
      return { ...state };
    },
  };
  const prisma = {
    project: { findUnique: async () => ({ ownerId: 1 }) },
    appConfig: { upsert: async () => ({ data: {} }) },
    userConfig: { upsert: async () => ({ data: {} }) },
  };
  const aiService = {
    chat: async () => '',
    requestJson: async (_config: unknown, request: Record<string, unknown>) => {
      if (options.textAnswer) return options.textAnswer(request);
      throw new Error('未配置文本模型');
    },
    collectJsonResponse: async (_config: unknown, request: Record<string, unknown>) => {
      if (options.collectAnswer) return options.collectAnswer(request);
      throw new Error('未配置 JSON 模型');
    },
    parseJsonResponseContent: async () => ({}),
    listModels: async () => ({ success: true, message: '', models: [] }),
    testImageModel: async () => ({}),
    generateImage: async () => {
      throw new Error('not used');
    },
    isImageModelAvailable: () => false,
    getTextQueueStatus: () => ({}),
    pauseQueueScope: () => 0,
    resumeQueueScope: () => undefined,
  };
  const service = new TaskService({
    prisma,
    aiService,
    technicalPlanStore,
    rejectionCheckStore: {},
    duplicateCheckStore: {},
    responseDeviationStore: {},
    tenderSourceService: {},
    knowledgeBaseService: {},
  } as unknown as ConstructorParameters<typeof TaskService>[0]);
  service.registerRunner('bid-analysis', async (ctx) => {
    analysisPayloads.push(ctx.payload);
    await ctx.updateTask({ status: 'success', progress: 100, logs: ['解析完成'] }, true);
  });
  return {
    service,
    analysisPayloads,
    getState: () => ({ ...state }),
    setSelectedSection: (id: string, title: string) => {
      state = {
        ...state,
        selectedSectionId: id,
        selectedSectionTitle: title,
        tenderFile: { ...(state.tenderFile as Record<string, unknown>), selectedSectionId: id, selectedSectionTitle: title },
      };
    },
  };
}

async function waitFor(predicate: () => boolean, message: string, timeoutMs = 1500): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待超时：${message}`);
}

test('自动识别流程：判定为单标段后自动续接招标解析', async () => {
  const harness = createHarness({
    markdown: SINGLE_MARKDOWN,
    autoEnabled: true,
    mode: 'single',
    textAnswer: async () => ({ has_multiple: false }),
  });
  const result = await harness.service.startBidAnalysis(1, { mode: 'key', selected_task_ids: [] });
  assert.equal(result.phase, 'preparing');
  await waitFor(() => harness.analysisPayloads.length === 1, '自动续接招标解析');
  const state = harness.getState();
  assert.equal(state.bidSectionAutoMode, 'single');
  assert.equal(state.bidSectionMode, 'single');
  assert.equal((state.bidSections as unknown[]).length, 0);
});

test('自动识别流程：判定为多标段并提取清单后等待选段，选段后自动续接解析', async () => {
  const harness = createHarness({
    markdown: MULTI_MARKDOWN,
    autoEnabled: true,
    mode: 'single',
    textAnswer: async () => ({ has_multiple: true }),
    collectAnswer: async () => sectionAnswer(),
  });
  const result = await harness.service.startBidAnalysis(1, { mode: 'key', selected_task_ids: [] });
  assert.equal(result.phase, 'preparing');
  await waitFor(() => {
    const state = harness.getState();
    return state.bidSectionExtractionStatus === 'success'
      && Array.isArray(state.bidSections) && state.bidSections.length === 2;
  }, '多标段清单提取');
  // 给 afterSettled 留出执行时间，使其暂存解析请求。
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(harness.analysisPayloads.length, 0);
  const before = harness.getState();
  assert.equal(before.bidSectionAutoMode, 'multiple');
  assert.equal(before.bidSectionMode, 'multiple');

  harness.setSelectedSection('section-1', '一标段');
  await harness.service.resumePendingBidAnalysis(1);
  await waitFor(() => harness.analysisPayloads.length === 1, '选段后续接招标解析');
});

test('手动单标段：直接启动招标解析，不触发自动识别', async () => {
  let textCalls = 0;
  const harness = createHarness({
    markdown: SINGLE_MARKDOWN,
    autoEnabled: false,
    mode: 'single',
    textAnswer: async () => {
      textCalls += 1;
      return { has_multiple: false };
    },
  });
  const result = await harness.service.startBidAnalysis(1, { mode: 'key', selected_task_ids: [] });
  assert.equal(result.phase, 'analysis-started');
  assert.ok(result.taskId);
  await waitFor(() => harness.analysisPayloads.length === 1, '直接启动解析');
  assert.equal(textCalls, 0);
  assert.equal(harness.getState().bidSectionAutoMode, null);
});

test('手动多标段且清单未就绪：先提取清单，选段后续接解析', async () => {
  const harness = createHarness({
    markdown: MULTI_MARKDOWN,
    autoEnabled: false,
    mode: 'multiple',
    collectAnswer: async () => sectionAnswer(),
  });
  const result = await harness.service.startBidAnalysis(1, { mode: 'key', selected_task_ids: [] });
  assert.equal(result.phase, 'preparing');
  await waitFor(() => {
    const state = harness.getState();
    return state.bidSectionExtractionStatus === 'success'
      && Array.isArray(state.bidSections) && state.bidSections.length === 2;
  }, '手动多标段提取');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(harness.analysisPayloads.length, 0);
  harness.setSelectedSection('section-2', '二标段');
  await harness.service.resumePendingBidAnalysis(1);
  await waitFor(() => harness.analysisPayloads.length === 1, '选段后续接解析');
});

test('取消待解析请求后，选段不再自动续接', async () => {
  const harness = createHarness({
    markdown: MULTI_MARKDOWN,
    autoEnabled: false,
    mode: 'multiple',
    collectAnswer: async () => sectionAnswer(),
  });
  await harness.service.startBidAnalysis(1, { mode: 'key', selected_task_ids: [] });
  await waitFor(() => {
    const state = harness.getState();
    return state.bidSectionExtractionStatus === 'success'
      && Array.isArray(state.bidSections) && state.bidSections.length === 2;
  }, '多标段提取');
  await new Promise((resolve) => setTimeout(resolve, 30));
  harness.service.cancelPendingBidAnalysis(1);
  harness.setSelectedSection('section-1', '一标段');
  await harness.service.resumePendingBidAnalysis(1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(harness.analysisPayloads.length, 0);
});
