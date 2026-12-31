import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskService } from './service';

type AnyRecord = Record<string, any>;

function runningTask(type: string, trace: string): AnyRecord {
  return {
    task_id: `task-${type}`,
    type,
    status: 'running',
    progress: 20,
    logs: [],
    started_at: '2026-12-31T00:00:00.000Z',
    updated_at: '2026-12-31T00:00:00.000Z',
    diagnostic_trace_id: trace,
    stats: {},
  };
}

test('重启恢复：中断任务落盘 error/paused 并收尾各自的诊断 trace', async () => {
  const technicalPlan: AnyRecord = {
    bidSectionExtractionTask: runningTask('bid-section-extraction', 'trace-bid-section'),
    bidAnalysisTask: runningTask('bid-analysis', 'trace-bid-analysis'),
    bidAnalysisTasks: { projectOverview: { status: 'running' } },
    outlineGenerationTask: runningTask('outline-generation', 'trace-outline'),
    outlineNodeClassificationTask: runningTask('outline-node-classification', 'trace-outline-node'),
    contentGenerationTask: {
      ...runningTask('content-generation', 'trace-content'),
      stats: { content: { phase: 'writing' } },
    },
    globalFactsTask: runningTask('global-facts-generation', 'trace-global-facts'),
  };
  const rejectionState: AnyRecord = {
    extractionTask: runningTask('rejection-items-extraction', 'trace-rejection-extraction'),
    checkTask: runningTask('rejection-check-run', 'trace-rejection-check'),
  };
  const duplicateState: AnyRecord = {
    analysisTask: runningTask('duplicate-analysis', 'trace-duplicate'),
  };
  const responseDeviationState: AnyRecord = {
    generationTask: runningTask('response-deviation-generation', 'trace-response-deviation'),
  };
  const diagnosticFinishes: Array<{ traceId: string; data: AnyRecord }> = [];
  const taskService = new TaskService({
    prisma: {} as never,
    aiService: {} as never,
    technicalPlanStore: {
      loadTechnicalPlan: async () => technicalPlan,
      updateTechnicalPlan: async (_projectId: number, partial: AnyRecord) => {
        Object.assign(technicalPlan, partial);
        return technicalPlan;
      },
    } as never,
    rejectionCheckStore: {
      loadRejectionCheck: async () => rejectionState,
      updateRejectionCheck: async (_projectId: number, partial: AnyRecord) => {
        Object.assign(rejectionState, partial);
        return rejectionState;
      },
    } as never,
    duplicateCheckStore: {
      loadDuplicateCheck: async () => duplicateState,
      updateDuplicateCheck: async (_projectId: number, partial: AnyRecord) => {
        Object.assign(duplicateState, partial);
        return duplicateState;
      },
    } as never,
    responseDeviationStore: {
      loadResponseDeviation: async () => responseDeviationState,
      updateResponseDeviation: async (_projectId: number, partial: AnyRecord) => {
        Object.assign(responseDeviationState, partial);
        return responseDeviationState;
      },
    } as never,
    tenderSourceService: { getSnapshot: async () => ({}) } as never,
    knowledgeBaseService: {} as never,
    aiDiagnostics: {
      finishRun: async (traceId: string, data: AnyRecord) => {
        diagnosticFinishes.push({ traceId, data });
      },
    } as never,
  });

  assert.deepEqual(await taskService.getActiveTasks(7), []);

  assert.equal(technicalPlan.bidSectionExtractionTask.status, 'error');
  assert.equal(technicalPlan.bidAnalysisTask.status, 'error');
  assert.equal(technicalPlan.outlineGenerationTask.status, 'error');
  assert.equal(technicalPlan.outlineNodeClassificationTask.status, 'error');
  assert.equal(technicalPlan.globalFactsTask.status, 'error');
  assert.equal(technicalPlan.contentGenerationTask.status, 'paused');
  assert.equal(technicalPlan.contentGenerationTask.stats.content.phase, 'generating');
  assert.equal(rejectionState.extractionTask.status, 'error');
  assert.equal(rejectionState.checkTask.status, 'error');
  assert.equal(duplicateState.analysisTask.status, 'error');
  assert.equal(responseDeviationState.generationTask.status, 'error');

  const recoveredTasks: AnyRecord[] = [
    technicalPlan.bidSectionExtractionTask,
    technicalPlan.bidAnalysisTask,
    technicalPlan.outlineGenerationTask,
    technicalPlan.outlineNodeClassificationTask,
    technicalPlan.contentGenerationTask,
    technicalPlan.globalFactsTask,
    rejectionState.extractionTask,
    rejectionState.checkTask,
    duplicateState.analysisTask,
    responseDeviationState.generationTask,
  ];
  assert.deepEqual(
    diagnosticFinishes.map((finish) => finish.traceId).sort(),
    recoveredTasks.map((task) => task.diagnostic_trace_id).sort(),
  );
  for (const task of recoveredTasks) {
    const finish = diagnosticFinishes.find((entry) => entry.traceId === task.diagnostic_trace_id);
    assert.equal(finish?.data.status, 'error');
    assert.equal(finish?.data.stage, 'complete');
    assert.equal(finish?.data.errorCode, 'AI_UNKNOWN_ERROR');
    assert.equal(finish?.data.errorMessage, task.logs[task.logs.length - 1]);
  }
});
