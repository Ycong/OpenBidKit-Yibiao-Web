import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { runOutlineGenerationV2, type OutlineGenerationV2Deps } from './outline-generation-v2';
import { shouldUseOutlineGenerationV2 } from './outline-generation';
import { getPersistentAgentTaskPaths, OUTLINE_AGENT_TASK_KEY } from '../../agent/pi/piPersistentTaskStore';
import * as V2 from '../utils/outlineGenerationV2';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-outline-v2-'));
const previousDataDir = process.env.YIBIAO_DATA_DIR;
process.env.YIBIAO_DATA_DIR = dataDir;

after(() => {
  if (previousDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function makeWorkspaceStore(plan: Record<string, any>): {
  store: Record<string, any>;
  updates: Array<Record<string, any>>;
} {
  const updates: Array<Record<string, any>> = [];
  return {
    updates,
    store: {
      loadTechnicalPlan: async () => plan,
      updateTechnicalPlan: async (partial: Record<string, any>) => {
        updates.push(partial);
        Object.assign(plan, partial);
        return plan;
      },
    },
  };
}

function makeStore(plan: Record<string, any>, options: { docxPaths?: string[] } = {}): Record<string, any> {
  const state = { plan };
  return {
    get plan() {
      return state.plan;
    },
    loadTechnicalPlan: async () => state.plan,
    updateTechnicalPlan: async (_projectId: number, partial: Record<string, any>) => {
      Object.assign(state.plan, partial);
      return state.plan;
    },
    readOriginalPlanMarkdown: async () => '',
    readTenderMarkdown: async () => '# 招标文件\n\n## 技术评分项\n\n1. 方案一\n2. 方案二\n\n投标文件格式：\n\n附件一 投标函\n附件二 技术方案\n',
    listTenderSourceDocxRelativePaths: async () => options.docxPaths || [],
    listTenderSourceFiles: async () => [],
    readTenderSourceMarkdown: async () => '',
  };
}

function makeContext(
  plan: Record<string, any>,
  payload: Record<string, any>,
  agentService: Record<string, any>,
  storeOptions: { docxPaths?: string[] } = {},
): {
  ctx: any;
  calls: Array<{ partial: Record<string, any>; persist?: boolean }>;
  workspaceUpdates: Array<Record<string, any>>;
  store: Record<string, any>;
  workspaceStore: Record<string, any>;
} {
  const { store: workspaceStore, updates: workspaceUpdates } = makeWorkspaceStore(plan);
  const store = makeStore(plan, storeOptions);
  const calls: Array<{ partial: Record<string, any>; persist?: boolean }> = [];
  let task: Record<string, any> = {
    task_id: 'outline-v2-task',
    type: 'outline-generation',
    status: 'running',
    progress: 0,
    logs: [],
    stats: {},
  };
  const controller = new AbortController();
  const ctx = {
    projectId: 9,
    prisma: {} as any,
    aiService: { requestJson: async () => ({ groups: [] }) } as any,
    agentService,
    workspaceStore,
    knowledgeBaseService: { readMarkdown: async () => '' },
    config: {},
    updateTask: async (partial: Record<string, any>, persist?: boolean) => {
      calls.push({ partial, persist });
      task = { ...task, ...partial, logs: partial.logs || task.logs };
      return task;
    },
    payload: { outline_generation_version: 'v2', ...payload },
    previousState: {},
    taskControl: {
      queueScopeId: '',
      pauseRequested: false,
      isPauseRequested: () => false,
      requestPause: async () => { throw new Error('not used'); },
      signal: controller.signal,
    },
  };
  return { ctx, calls, workspaceUpdates, store, workspaceStore };
}

function makeFakeAgent(options: {
  stages: string[];
  initialOutline: any;
  onStage?: (stage: string, workspaceDir: string) => void;
  questionOption?: string;
}) {
  const workspaceDir = getPersistentAgentTaskPaths(OUTLINE_AGENT_TASK_KEY).workspaceDir;
  const questions: any[] = [];
  const runTask = async (payload: Record<string, any>) => {
    const stage = String(payload.persistent_task?.initial_stage || '');
    options.stages.push(stage);
    fs.mkdirSync(workspaceDir, { recursive: true });
    for (const file of payload.files || []) {
      const target = path.join(workspaceDir, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content ?? '', 'utf8');
    }
    if (stage === 'initial-outline') {
      fs.writeFileSync(path.join(workspaceDir, V2.OUTLINE_OUTPUT_FILE), JSON.stringify(options.initialOutline, null, 2), 'utf8');
    }
    options.onStage?.(stage, workspaceDir);
    const outputFile = payload.output_file || V2.OUTLINE_OUTPUT_FILE;
    const outputContent = fs.existsSync(path.join(workspaceDir, outputFile))
      ? fs.readFileSync(path.join(workspaceDir, outputFile), 'utf8')
      : '';
    const validationResult = await payload.validateOutput(
      { output_content: outputContent, assistant_text: 'ok' },
      {
        attempt: 1,
        max_retries: 1,
        task_id: 'agent-v2-task',
        title: payload.title,
        output_file: outputFile,
        workspace_dir: workspaceDir,
        session_id: 'session-v2',
        retry_attempts: [],
      },
    );
    return {
      success: true,
      task_id: 'agent-v2-task',
      title: payload.title,
      workspace_dir: workspaceDir,
      output_file: outputFile,
      output_content: outputContent,
      assistant_text: 'ok',
      diff: [],
      session_id: 'session-v2',
      retry_count: 0,
      retry_attempts: [],
      validation_result: validationResult,
    };
  };
  const requestQuestion = async (question: any) => {
    questions.push(question);
    return { option_id: options.questionOption || 'accept' };
  };
  return { agentService: { runTask, requestQuestion }, questions, workspaceDir };
}

test('shouldUseOutlineGenerationV2: 仅识别显式 v2 开关，不复用 agent_v2', () => {
  assert.equal(shouldUseOutlineGenerationV2({ outline_generation_version: 'v2' }), true);
  assert.equal(shouldUseOutlineGenerationV2({ outline_generation_version: 2 }), true);
  assert.equal(shouldUseOutlineGenerationV2({ outline_v2: true }), true);
  assert.equal(shouldUseOutlineGenerationV2({ outlineV2: true }), true);
  assert.equal(shouldUseOutlineGenerationV2({ agent_v2: true }), false);
  assert.equal(shouldUseOutlineGenerationV2({}), false);
});

test('目录生成 v2: 有技术评分且多分支时走完整六阶段，叶子不足由用户确认后调整', async () => {
  const plan: Record<string, any> = {
    outlineMode: 'standalone-technical',
    techRequirements: '## 技术评分项\n\n1. 方案一\n2. 方案二\n',
    projectOverview: '项目概述',
    outlineWordControlOptions: { minWordsWan: 0.9, maxWordsWan: 0.9 },
  };
  const stages: string[] = [];
  let scoreBranches: Array<{ node_id: string; node_title: string }> = [];
  let initialIds: string[] = [];
  const fake = makeFakeAgent({
    stages,
    questionOption: 'adjust',
    initialOutline: {
      outline: [
        { id: null, title: '方案一', description: '方案一说明', content_mode: 'ai-generate' },
        { id: null, title: '方案二', description: '方案二说明', content_mode: 'ai-generate' },
      ],
    },
    onStage: (stage, workspaceDir) => {
      const outlinePath = path.join(workspaceDir, V2.OUTLINE_OUTPUT_FILE);
      const current = JSON.parse(fs.readFileSync(outlinePath, 'utf8')) as { outline: any[] };
      if (stage === 'score-planning') {
        initialIds = current.outline.map((item) => item.id);
        scoreBranches = current.outline.map((item, index) => ({
          node_id: item.id,
          node_title: item.title,
          score_item_level: 1,
          mappings: [{ requirement_id: `R${index + 1}`, target_title: item.title }],
        }));
        fs.writeFileSync(path.join(workspaceDir, V2.TECHNICAL_SCORE_GROUPS_FILE), JSON.stringify({
          groups: current.outline.map((item, index) => ({
            requirement_id: `R${index + 1}`,
            title: item.title,
            description: item.description,
            detail_points: ['评分细项'],
          })),
        }, null, 2), 'utf8');
        fs.writeFileSync(path.join(workspaceDir, V2.SCORE_DIRECTORY_PLAN_FILE), JSON.stringify({
          allow_root_changes: false,
          branches: scoreBranches,
          extra_titles: [],
        }, null, 2), 'utf8');
      }
      if (stage === 'leaf_allocation') {
        fs.writeFileSync(path.join(workspaceDir, V2.LEAF_ALLOCATION_FILE), JSON.stringify({
          mode: 'allocated',
          target_ai_leaf_count: 3,
          fixed_ai_leaf_count: 0,
          allocatable_ai_leaf_count: 3,
          allocations: [
            { node_id: initialIds[0], leaf_count: 2 },
            { node_id: initialIds[1], leaf_count: 1 },
          ],
        }, null, 2), 'utf8');
      }
      if (stage === 'leaf_adjustment') {
        const root = { ...current.outline[0] } as Record<string, any>;
        delete root.content_mode;
        const adjusted = {
          outline: [
            {
              ...root,
              children: [
                { id: null, title: '方案一子项A', description: '子项A', content_mode: 'ai-generate' },
                { id: null, title: '方案一子项B', description: '子项B', content_mode: 'ai-generate' },
              ],
            },
            current.outline[1],
          ],
        };
        fs.writeFileSync(outlinePath, JSON.stringify(adjusted, null, 2), 'utf8');
      }
      if (stage === 'outline_review') {
        fs.writeFileSync(path.join(workspaceDir, V2.OUTLINE_REVIEW_FILE), JSON.stringify({
          status: 'passed',
          issues: [],
          user_feedback: '',
          summary: '审核通过',
        }, null, 2), 'utf8');
      }
    },
  });
  const { ctx, calls, store, workspaceUpdates } = makeContext(plan, { outline_mode: 'standalone-technical' }, fake.agentService);
  const deps: OutlineGenerationV2Deps = {
    store: store as any,
    workspaceStore: { updateTechnicalPlan: async (partial) => { workspaceUpdates.push(partial); Object.assign(plan, partial); return plan; } },
    openXmlService: { listBlocks: async () => ({ sources: [], blockCount: 0 }) },
  };

  await runOutlineGenerationV2(ctx, deps);

  assert.deepEqual(stages, [
    'initial-outline',
    'score-planning',
    'leaf_allocation',
    'children_generation',
    'leaf_adjustment',
    'outline_review',
  ]);
  assert.equal(fake.questions.length, 1);
  assert.equal(fake.questions[0].options[0].label, '接受当前结果');
  assert.equal(fake.questions[0].options[1].label, '允许 Agent 自行调整');
  const finalOutline = plan.outlineData.outline;
  assert.equal(finalOutline.length, 2);
  assert.deepEqual(finalOutline.map((item: any) => item.id), initialIds);
  assert.equal(finalOutline[0].children.length, 2);
  assert.equal(finalOutline[0].children[0].contentMode, 'ai-generate');
  assert.equal(finalOutline[1].contentMode, 'ai-generate');
  assert.equal((plan.outlineGenerationTask as any).status, 'success');
  assert.equal((plan.outlineGenerationTask as any).stats.outline.current_leaf_count, 3);
  assert.equal((plan.outlineGenerationTask as any).stats.outline.word_adjustment_attempts, 1);
  assert.ok(calls.some((call) => call.partial.status === 'success'));
});

test('目录生成 v2: 模板抽取失败只清理模板，目录仍保存并标记模板失败', async () => {
  const plan: Record<string, any> = {
    outlineMode: 'response-file',
    techRequirements: '## 技术评分项\n\n没有提及\n',
    projectOverview: '项目概述',
  };
  const stages: string[] = [];
  const fake = makeFakeAgent({
    stages,
    initialOutline: {
      basis: 'response-requirements',
      format_scope: null,
      outline: [
        { id: null, title: '投标函', description: '投标函', content_mode: 'template-fill' },
        { id: null, title: '技术方案', description: '技术方案', content_mode: 'ai-generate' },
      ],
    },
    onStage: (stage, workspaceDir) => {
      if (stage === 'outline_review') {
        fs.writeFileSync(path.join(workspaceDir, V2.OUTLINE_REVIEW_FILE), JSON.stringify({
          status: 'passed',
          issues: [],
          user_feedback: '',
          summary: '审核通过',
        }, null, 2), 'utf8');
      }
    },
  });
  const { ctx, calls, store, workspaceUpdates } = makeContext(
    plan,
    { outline_mode: 'response-file', no_technical_score_mode: true },
    fake.agentService,
    { docxPaths: ['tender-originals/a.docx'] },
  );
  const cleared: number[] = [];
  let templateCalls = 0;
  const deps: OutlineGenerationV2Deps = {
    store: store as any,
    workspaceStore: { updateTechnicalPlan: async (partial) => { workspaceUpdates.push(partial); Object.assign(plan, partial); return plan; } },
    openXmlService: {
      listBlocks: async () => ({
        sources: [{
          path: 'tender-originals/a.docx',
          blocks: [{ index: 0, kind: 'paragraph', heading: true, outline_level: 1, empty: false, text: '招标文件' }],
        }],
        blockCount: 1,
      }),
    },
    createBidTemplateService: (() => ({
      extractBidTemplate: async () => {
        templateCalls += 1;
        throw new Error('模板抽取失败');
      },
    })) as any,
    clearBidTemplateDirectory: (projectId) => { cleared.push(projectId); },
  };

  await runOutlineGenerationV2(ctx, deps);

  assert.deepEqual(stages, ['initial-outline', 'children_generation', 'outline_review']);
  assert.equal(templateCalls, 1);
  // 开始清一次 + 模板失败清一次
  assert.equal(cleared.length, 2);
  const finalOutline = plan.outlineData.outline;
  assert.deepEqual(finalOutline.map((item: any) => item.title), ['投标函', '技术方案']);
  assert.equal(finalOutline[0].contentMode, 'template-fill');
  assert.equal(finalOutline[1].contentMode, 'ai-generate');
  const task = plan.outlineGenerationTask as any;
  assert.equal(task.status, 'success');
  assert.equal(task.stats.template_agent.status, 'error');
  assert.match(task.stats.template_agent.error, /模板抽取失败/);
  assert.ok(calls.some((call) => call.partial.status === 'success'));
});

test('目录生成 v2: Agent 单飞返回 busy 时明确失败', async () => {
  const plan: Record<string, any> = { outlineMode: 'aligned', projectOverview: '项目概述' };
  const { ctx, store, workspaceUpdates } = makeContext(plan, { outline_mode: 'aligned' }, {
    runTask: async () => ({ success: false, status: 'busy', skipped: true, message: 'Agent busy' }),
  });
  const deps: OutlineGenerationV2Deps = {
    store: store as any,
    workspaceStore: { updateTechnicalPlan: async (partial) => { workspaceUpdates.push(partial); Object.assign(plan, partial); return plan; } },
    openXmlService: { listBlocks: async () => ({ sources: [], blockCount: 0 }) },
  };
  await assert.rejects(
    () => runOutlineGenerationV2(ctx, deps),
    /Agent 正在执行其他任务/,
  );
});
