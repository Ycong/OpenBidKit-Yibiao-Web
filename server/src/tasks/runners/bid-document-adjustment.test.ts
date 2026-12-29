import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runBidDocumentAdjustmentTask } from './bid-document-adjustment';
import { ADJUSTMENT_OUTLINE_FILE } from '../../technical-plan/documentAdjustment';

function preparePlan() {
  return {
    workflowKind: 'technical-plan',
    documentAdjustmentEnabled: true,
    outlineData: {
      project_name: '调整测试项目',
      outline: [
        {
          id: '1', title: '第一章 概述', description: '描述', contentMode: 'ai-generate',
          children: [{ id: '1.1', title: '项目理解', description: '理解', contentMode: 'ai-generate', content: '原正文' }],
        },
      ],
    },
    contentGenerationSections: {
      '1.1': { id: '1.1', title: '项目理解', status: 'success', content: '原正文' },
    },
    contentGenerationRuntime: { phase: 'generating', section_words: { '1.1': 3 } },
    contentGenerationOptions: {},
    globalFacts: [],
    bidAnalysisTasks: {},
  };
}

function buildContext(plan: Record<string, any>, agentService: any, extras: Record<string, any> = {}) {
  const updates: Array<Record<string, any>> = [];
  const ctx: any = {
    projectId: 9,
    prisma: { project: { findUnique: async () => ({ projectCode: 'P1', name: '调整测试项目' }) } },
    aiService: {},
    agentService,
    workspaceStore: {
      loadTechnicalPlan: async () => plan,
      updateTechnicalPlan: async (partial: Record<string, any>) => { Object.assign(plan, partial); return plan; },
      readTenderMarkdown: async () => '',
    },
    knowledgeBaseService: {},
    config: {},
    updateTask: async (partial: Record<string, any>) => {
      const next = { task_id: 'task-1', type: 'bid-document-adjustment', status: 'running', progress: 0, logs: [], started_at: '', updated_at: '', pause_requested: false, ...partial };
      updates.push(next);
      Object.assign(plan, { bidDocumentAdjustmentTask: next });
      return next;
    },
    payload: { requirement: '把第 1.1 节正文改为新内容，并把标题改为“项目理解（修订）”' },
    taskControl: { queueScopeId: 'q', pauseRequested: false, isPauseRequested: () => false, requestPause: async () => ({}) },
    previousState: plan,
    ...extras,
  };
  return { ctx, updates };
}

test('bid-document-adjustment：假 Agent 改工作区文件后同步目录/正文/状态并持久化任务', async () => {
  const plan = preparePlan();
  let capturedValidateOutput: any = null;
  let capturedFiles: any[] = [];
  const agentService = {
    runTask: async (payload: any) => {
      capturedValidateOutput = payload.validateOutput;
      capturedFiles = payload.files || [];
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adjust-run-'));
      for (const file of payload.files || []) {
        const target = path.join(dir, file.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, file.content, 'utf8');
      }
      // 模拟 Agent 修改正文与标题
      fs.writeFileSync(path.join(dir, '正文/1.1.md'), 'AI 调整后的正文', 'utf8');
      const outline = JSON.parse(fs.readFileSync(path.join(dir, ADJUSTMENT_OUTLINE_FILE), 'utf8'));
      outline.outline[0].children[0].title = '项目理解（修订）';
      fs.writeFileSync(path.join(dir, ADJUSTMENT_OUTLINE_FILE), JSON.stringify(outline), 'utf8');
      const validation = await payload.validateOutput({}, { workspace_dir: dir, attempt: 1, max_retries: 1, task_id: 't', title: 't', output_file: 'x', session_id: 's', retry_attempts: [] });
      assert.ok(validation);
      return { success: true, task_id: 't', title: 't', workspace_dir: dir, output_file: 'agent-result.md', output_content: '', assistant_text: '已按要求调整正文与标题。', diff: [], session_id: 's', retry_count: 0, retry_attempts: [] };
    },
  };
  const { ctx, updates } = buildContext(plan, agentService);
  await runBidDocumentAdjustmentTask(ctx);
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'success');
  assert.equal(finalUpdate.progress, 100);
  assert.equal(finalUpdate.stats.adjustment.phase, 'completed');
  assert.deepEqual(finalUpdate.stats.adjustment.changed_node_ids, ['1.1']);
  assert.equal(finalUpdate.stats.adjustment.summary, '已按要求调整正文与标题。');
  assert.equal(plan.contentGenerationSections['1.1'].content, 'AI 调整后的正文');
  assert.equal(plan.contentGenerationSections['1.1'].title, '项目理解（修订）');
  assert.equal(plan.contentGenerationSections['1.1'].status, 'success');
  assert.equal(plan.outlineData.outline[0].children[0].content, 'AI 调整后的正文');
  assert.equal((plan.contentGenerationRuntime as any).phase, 'adjusting');
  assert.ok((plan.contentGenerationRuntime as any).content_revision);
  // 传给 Agent 的工作区应包含目录、正文与要求文件
  assert.ok(capturedFiles.some((file) => file.path === ADJUSTMENT_OUTLINE_FILE));
  assert.ok(capturedFiles.some((file) => file.path === '正文/1.1.md' && file.content === '原正文'));
  assert.ok(capturedFiles.some((file) => file.path === '调整要求.md' && file.content.includes('把第 1.1 节正文改为新内容')));
  assert.equal(typeof capturedValidateOutput, 'function');
});

test('bid-document-adjustment：校验发现无修改时抛错，任务失败并保留原正文', async () => {
  const plan = preparePlan();
  const agentService = {
    runTask: async (payload: any) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adjust-run-'));
      for (const file of payload.files || []) {
        const target = path.join(dir, file.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, file.content, 'utf8');
      }
      let validationError = '';
      try {
        await payload.validateOutput({}, { workspace_dir: dir, attempt: 1, max_retries: 1, task_id: 't', title: 't', output_file: 'x', session_id: 's', retry_attempts: [] });
      } catch (error: any) {
        validationError = error.message;
      }
      assert.match(validationError, /未检测到任何目录或正文修改/);
      return { success: true, task_id: 't', title: 't', workspace_dir: dir, output_file: 'agent-result.md', output_content: '', assistant_text: '', diff: [], session_id: 's', retry_count: 0, retry_attempts: [] };
    },
  };
  const { ctx, updates } = buildContext(plan, agentService);
  await runBidDocumentAdjustmentTask(ctx);
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'error');
  assert.match(String(finalUpdate.error), /未检测到任何目录或正文修改/);
  assert.equal(plan.contentGenerationSections['1.1'].content, '原正文');
});

test('bid-document-adjustment：未启用或 Agent busy 时明确失败', async () => {
  const disabledPlan = { ...preparePlan(), documentAdjustmentEnabled: false };
  await assert.rejects(() => runBidDocumentAdjustmentTask(buildContext(disabledPlan, {}).ctx), /请先确认启用 AI 调整/);

  const plan = preparePlan();
  const { ctx, updates } = buildContext(plan, { runTask: async () => ({ success: false, status: 'busy', skipped: true, message: 'Agent 正在处理其他任务' }) });
  await runBidDocumentAdjustmentTask(ctx);
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'error');
  assert.match(String(finalUpdate.error), /Agent 正在处理其他任务/);
});

test('bid-document-adjustment：暂停后 resume 从 previousState 恢复原要求', async () => {
  const plan = preparePlan();
  let capturedPrompt = '';
  const agentService = {
    runTask: async (payload: any) => {
      capturedPrompt = String(payload.prompt || '');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adjust-resume-'));
      for (const file of payload.files || []) {
        const target = path.join(dir, file.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, file.content, 'utf8');
      }
      fs.writeFileSync(path.join(dir, '正文/1.1.md'), '恢复后调整正文', 'utf8');
      await payload.validateOutput({}, { workspace_dir: dir, attempt: 1, max_retries: 1, task_id: 't', title: 't', output_file: 'x', session_id: 's', retry_attempts: [] });
      return { success: true, task_id: 't', title: 't', workspace_dir: dir, output_file: 'agent-result.md', output_content: '', assistant_text: '恢复完成', diff: [], session_id: 's', retry_count: 0, retry_attempts: [] };
    },
  };
  const previousState = {
    ...plan,
    bidDocumentAdjustmentTask: {
      task_id: 'old', status: 'paused',
      stats: { adjustment: { origin: 'adjust', requirement: '上次的暂停要求：优化第 1.1 节', section_ids: ['1.1'], phase: 'paused' } },
    },
  };
  const { ctx, updates } = buildContext(plan, agentService, { payload: { resume: true }, previousState });
  await runBidDocumentAdjustmentTask(ctx);
  assert.match(capturedPrompt, /上次的暂停要求：优化第 1\.1 节/);
  assert.equal(updates.at(-1)?.status, 'success');
  assert.equal(plan.contentGenerationSections['1.1'].content, '恢复后调整正文');
});
