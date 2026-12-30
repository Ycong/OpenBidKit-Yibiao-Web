// P0-2：新增任务化路由（商务模板抽取 / 规则表编制 / 商务表格生成）接入项目锁、SSE 状态与取消。
import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

const { TaskService } = await import('../tasks/service');
const { taskRoutes } = await import('./tasks');

function buildApp() {
  let technicalPlanState: Record<string, any> = {};
  let extractionSignal: AbortSignal | undefined;
  const technicalPlanStore = {
    loadTechnicalPlan: async () => ({ ...technicalPlanState }),
    updateTechnicalPlan: async (_projectId: number, partial: Record<string, unknown>) => {
      technicalPlanState = { ...technicalPlanState, ...partial };
      return technicalPlanState;
    },
    readTenderMarkdown: async () => '',
    readOriginalTenderMarkdown: async () => '',
    readOriginalPlanMarkdown: async () => '',
    prepareBidSectionExtraction: async () => technicalPlanState,
  };
  const emptyStore = {
    loadRejectionCheck: async () => ({}),
    updateRejectionCheck: async () => ({}),
    readDocumentMarkdown: async () => '',
    loadDuplicateCheck: async () => ({}),
    updateDuplicateCheck: async () => ({}),
    loadResponseDeviation: async () => ({}),
    updateResponseDeviation: async () => ({}),
    getWorkspace: async () => ({}),
    saveGeneratedRows: async () => ({}),
  };
  const prisma = {
    project: { findUnique: async () => ({ id: 1, ownerId: 3 }) },
    appConfig: { upsert: async () => ({ data: {} }) },
    userConfig: { upsert: async () => ({ data: {} }) },
  };
  const taskService = new TaskService({
    prisma: prisma as never,
    aiService: { resumeQueueScope: () => undefined } as never,
    technicalPlanStore: technicalPlanStore as never,
    rejectionCheckStore: emptyStore as never,
    duplicateCheckStore: emptyStore as never,
    responseDeviationStore: emptyStore as never,
    tenderSourceService: { getSnapshot: async () => ({}) } as never,
    knowledgeBaseService: {} as never,
  });
  // 抽取任务：等待取消信号，验证可中止。
  taskService.registerRunner('bid-template-extraction', async (ctx) => {
    extractionSignal = ctx.taskControl.signal;
    await new Promise<void>((_resolve, reject) => {
      const signal = ctx.taskControl.signal;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener('abort', () => reject(signal?.reason), { once: true });
    });
  });
  taskService.registerRunner('bid-template-rule-tables', async (ctx) => {
    await ctx.updateTask({ status: 'success', progress: 100, logs: ['规则表编制完成'] }, true);
  });
  taskService.registerRunner('bid-template-auto-fill', async (ctx) => {
    await ctx.updateTask({ status: 'success', progress: 100, logs: ['普通字段预填完成'] }, true);
  });
  taskService.registerRunner('business-tables-generation', async (ctx) => {
    await ctx.updateTask({ status: 'success', progress: 100, logs: ['商务表格生成完成'] }, true);
  });
  taskService.registerRunner('outline-adjustment', async (ctx) => {
    await ctx.updateTask({ status: 'success', progress: 100, logs: ['目录 AI 调整完成'] }, true);
  });
  taskService.registerRunner('outline-node-classification', async (ctx) => {
    await ctx.updateTask({ status: 'success', progress: 100, logs: ['目录待分类节点自动分类完成'] }, true);
  });
  taskService.registerRunner('global-facts-adjustment', async (ctx) => {
    await ctx.updateTask({ status: 'success', progress: 100, logs: ['全局事实 AI 调整完成'] }, true);
  });

  const app = Fastify();
  app.decorate('taskService', taskService);
  app.addHook('onRequest', async (req) => {
    (req as unknown as { projectId: number }).projectId = 1;
  });
  app.register(taskRoutes, { prefix: '/api' });
  return {
    app,
    taskService,
    state: () => technicalPlanState,
    extractionSignal: () => extractionSignal,
  };
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let index = 0; index < 200; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等待超时：${label}`);
}

test('任务化路由：新建三个 start-* 路由，登记 runner 后返回任务态并落盘字段', async () => {
  const { app, state } = buildApp();
  try {
    let response = await app.inject({ method: 'POST', url: '/api/tasks/start-business-tables-generation', payload: { itemIds: ['b1'] } });
    assert.equal(response.statusCode, 200);
    const task = response.json();
    assert.equal(task.type, 'business-tables-generation');
    assert.equal(task.status, 'running');
    assert.ok(task.task_id);
    assert.equal(state().businessTablesGenerationTask?.task_id, task.task_id);
    await waitFor(() => state().businessTablesGenerationTask?.status === 'success', '商务表格生成任务完成');

    response = await app.inject({ method: 'POST', url: '/api/tasks/start-bid-template-rule-tables', payload: {} });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().type, 'bid-template-rule-tables');
    assert.ok(state().bidTemplateRuleTablesTask);
    await waitFor(() => state().bidTemplateRuleTablesTask?.status === 'success', '规则表编制任务完成');

    response = await app.inject({ method: 'POST', url: '/api/tasks/start-bid-template-auto-fill', payload: {} });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().type, 'bid-template-auto-fill');
    assert.ok(state().bidTemplateAutoFillTask);
    await waitFor(() => state().bidTemplateAutoFillTask?.status === 'success', '普通字段预填任务完成');
  } finally {
    await app.close();
  }
});

test('任务化路由：同组任务互斥、/tasks/cancel 可中止抽取任务', async () => {
  const { app, state, extractionSignal } = buildApp();
  try {
    let response = await app.inject({ method: 'POST', url: '/api/tasks/start-bid-template-extraction', payload: {} });
    assert.equal(response.statusCode, 200);
    const extraction = response.json();
    assert.equal(extraction.type, 'bid-template-extraction');

    // 技术方案组内互斥：抽取运行中不能再启动规则表编制。
    response = await app.inject({ method: 'POST', url: '/api/tasks/start-bid-template-rule-tables', payload: {} });
    assert.equal(response.statusCode, 409);
    assert.match(response.json().error, /正在执行/);

    response = await app.inject({
      method: 'POST',
      url: '/api/tasks/cancel',
      payload: { type: 'bid-template-extraction', reason: '测试取消抽取' },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().cancelled, ['bid-template-extraction']);
    assert.equal(extractionSignal()?.aborted, true);
    await waitFor(() => state().bidTemplateExtractionTask?.status === 'error', '抽取任务取消落盘');
    assert.match(state().bidTemplateExtractionTask?.error || '', /测试取消抽取/);

    await waitFor(() => extractionSignal()?.aborted === true, '取消信号');
    // 等任务清理后再启动下一任务
    for (let index = 0; index < 200; index += 1) {
      const active = await app.inject({ method: 'GET', url: '/api/tasks/active' });
      if (Array.isArray(active.json()) && active.json().length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    response = await app.inject({ method: 'POST', url: '/api/tasks/start-bid-template-rule-tables', payload: {} });
    assert.equal(response.statusCode, 200);
  } finally {
    await app.close();
  }
});

test('任务化路由：runner 未注册返回 501', async () => {
  const { app, taskService } = buildApp();
  try {
    taskService.unregisterRunner('bid-template-rule-tables');
    const response = await app.inject({ method: 'POST', url: '/api/tasks/start-bid-template-rule-tables', payload: {} });
    assert.equal(response.statusCode, 501);
    assert.match(response.json().error, /执行器尚未注册/);
  } finally {
    await app.close();
  }
});

test('任务化路由：start-outline-adjustment 与 start-global-facts-adjustment 返回任务态并落盘字段', async () => {
  const { app, state } = buildApp();
  try {
    let response = await app.inject({
      method: 'POST',
      url: '/api/tasks/start-outline-adjustment',
      payload: { requirement: '把第三章拆分为实施与运维两章' },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().type, 'outline-adjustment');
    assert.ok(state().outlineAdjustmentTask);
    await waitFor(() => state().outlineAdjustmentTask?.status === 'success', '目录调整任务完成');

    response = await app.inject({
      method: 'POST',
      url: '/api/tasks/start-global-facts-adjustment',
      payload: { requirement: '把运维响应时间统一改为 15 分钟' },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().type, 'global-facts-adjustment');
    assert.ok(state().globalFactsAdjustmentTask);
    await waitFor(() => state().globalFactsAdjustmentTask?.status === 'success', '全局事实调整任务完成');
  } finally {
    await app.close();
  }
});

test('任务化路由：start-outline-node-classification 返回任务态并落盘 outlineNodeClassificationTask', async () => {
  const { app, state } = buildApp();
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/start-outline-node-classification',
      payload: {},
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().type, 'outline-node-classification');
    assert.ok(state().outlineNodeClassificationTask);
    await waitFor(() => state().outlineNodeClassificationTask?.status === 'success', '目录分类识别任务完成');
    assert.ok(state().outlineNodeClassificationTask.logs.includes('目录待分类节点自动分类完成'));
  } finally {
    await app.close();
  }
});
