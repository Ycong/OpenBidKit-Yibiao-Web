import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskService } from './service';

test('任务引擎：cancelTask 中止 runner signal 并落盘取消错误，活动任务被清理', async () => {
  let responseState: Record<string, any> = {};
  let runnerMode: 'wait-for-cancel' | 'return-error' = 'wait-for-cancel';
  const diagnosticFinishes: Array<Record<string, unknown>> = [];
  const stores = {
    technicalPlan: {
      loadTechnicalPlan: async () => ({}),
      updateTechnicalPlan: async () => ({}),
      readTenderMarkdown: async () => '',
      readOriginalTenderMarkdown: async () => '',
      readOriginalPlanMarkdown: async () => '',
      prepareBidSectionExtraction: async () => ({}),
    },
    rejectionCheck: {
      loadRejectionCheck: async () => ({}),
      updateRejectionCheck: async () => ({}),
      readDocumentMarkdown: async () => '',
    },
    duplicateCheck: {
      loadDuplicateCheck: async () => ({}),
      updateDuplicateCheck: async () => ({}),
    },
    responseDeviation: {
      loadResponseDeviation: async () => responseState,
      updateResponseDeviation: async (_projectId: number, partial: Record<string, unknown>) => {
        responseState = { ...responseState, ...partial };
        return responseState;
      },
      getWorkspace: async () => ({}),
      saveGeneratedRows: async () => ({}),
    },
  };
  const prisma = {
    project: { findUnique: async () => ({ id: 7, ownerId: 3 }) },
    appConfig: { upsert: async () => ({ data: {} }) },
    userConfig: { upsert: async () => ({ data: {} }) },
  };
  const taskService = new TaskService({
    prisma: prisma as never,
    aiService: { resumeQueueScope: () => undefined } as never,
    technicalPlanStore: stores.technicalPlan as never,
    rejectionCheckStore: stores.rejectionCheck as never,
    duplicateCheckStore: stores.duplicateCheck as never,
    responseDeviationStore: stores.responseDeviation as never,
    tenderSourceService: { getSnapshot: async () => ({}) } as never,
    knowledgeBaseService: {} as never,
    aiDiagnostics: {
      startRun: async () => undefined,
      finishRun: async (_traceId: string, result: Record<string, unknown>) => {
        diagnosticFinishes.push(result);
      },
    } as never,
  });
  let releaseStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => { releaseStarted = resolve; });
  taskService.registerRunner('response-deviation-generation', async (ctx) => {
    if (runnerMode === 'return-error') {
      await ctx.updateTask({ status: 'error', error: '部分章节生成失败' }, true);
      return;
    }
    releaseStarted?.();
    await new Promise<void>((_resolve, reject) => {
      const signal = ctx.taskControl.signal;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });

  const task = await taskService.startResponseDeviationGeneration(7, {});
  await started;
  const cancelled = await taskService.cancelTask(7, 'response-deviation-generation', '测试取消当前任务');
  assert.equal(cancelled.task_id, task.task_id);

  let persisted: Record<string, any> | undefined;
  for (let index = 0; index < 100; index += 1) {
    persisted = responseState.generationTask;
    if (persisted?.status === 'error') break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(persisted?.status, 'error');
  assert.match(persisted?.error || '', /测试取消当前任务/);
  assert.equal(diagnosticFinishes.length, 1);
  assert.equal(diagnosticFinishes[0].status, 'error');

  const active = await taskService.getActiveTasks(7);
  assert.deepEqual(active, []);

  runnerMode = 'return-error';
  const partialFailure = await taskService.startResponseDeviationGeneration(7, {});
  for (let index = 0; index < 100; index += 1) {
    persisted = responseState.generationTask;
    if (persisted?.task_id === partialFailure.task_id && persisted.status === 'error') break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.equal(persisted?.task_id, partialFailure.task_id);
  assert.equal(persisted?.status, 'error');
  for (let index = 0; index < 100 && diagnosticFinishes.length < 2; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(diagnosticFinishes.length, 2);
  assert.equal(diagnosticFinishes[1].status, 'error');
  assert.equal(diagnosticFinishes[1].errorMessage, '部分章节生成失败');
  assert.deepEqual(await taskService.getActiveTasks(7), []);
});
