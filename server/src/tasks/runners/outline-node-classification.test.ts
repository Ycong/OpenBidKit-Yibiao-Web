import assert from 'node:assert/strict';
import test from 'node:test';
import { createOutlineNodeClassificationRunner } from './outline-node-classification';
import {
  CLASSIFICATION_OUTPUT_FILE,
  FULL_OUTLINE_INPUT_FILE,
  UNCLASSIFIED_NODES_FILE,
} from '../../technical-plan/outlineNodeClassification';

function makeUpdateTask() {
  const calls: Array<{ partial: Record<string, unknown>; persist?: boolean; eventPatch?: Record<string, unknown> }> = [];
  const updateTask = async (partial: Record<string, unknown>, persist?: boolean, eventPatch?: Record<string, unknown>) => {
    calls.push({ partial, persist, eventPatch });
    return {
      task_id: 'task-node-classification',
      type: 'outline-node-classification',
      status: 'running',
      progress: 0,
      logs: [],
      started_at: '',
      updated_at: '',
      pause_requested: false,
      ...partial,
    };
  };
  return { calls, updateTask };
}

function makeContext(agentService: unknown, updateTask: unknown, signal = new AbortController().signal): any {
  return {
    projectId: 1,
    prisma: {} as any,
    aiService: {} as any,
    agentService,
    workspaceStore: {},
    knowledgeBaseService: {},
    config: {},
    payload: {},
    previousState: {},
    taskControl: {
      queueScopeId: '',
      pauseRequested: false,
      isPauseRequested: () => false,
      requestPause: async () => { throw new Error('not used'); },
      signal,
    },
    updateTask,
  };
}

test('节点分类 runner：准备上下文→Agent 校验→回写分类并广播目录快照', async () => {
  const applied: Array<Record<string, unknown>> = [];
  let planLoads = 0;
  const plan: any = {
    outlineMode: 'response-file',
    outlineData: {
      outline: [
        { id: 'toc', title: '目录', contentMode: 'directory-generate' },
        { id: 'n1', title: '投标函', description: '投标函格式', contentMode: 'unclassified' },
      ],
    },
    outlineGenerationTask: { task_id: 'outline-1', type: 'outline-generation', status: 'success', stats: { format_sources: {} } },
  };
  const store = {
    loadTechnicalPlan: async () => { planLoads += 1; return plan; },
    applyClassifiedOutlineNodes: async (_projectId: number, items: Array<Record<string, unknown>>) => {
      applied.push(...items);
      return {
        outlineData: { outline: [{ id: 'toc', title: '目录', contentMode: 'directory-generate' }, { id: 'n1', title: '投标函', contentMode: 'template-fill' }] },
        outlineGenerationTask: plan.outlineGenerationTask,
      };
    },
    listTenderSourceDocxRelativePaths: async () => [],
    listTenderSourceFiles: async () => [],
    readTenderSourceMarkdown: async () => '',
    readTenderMarkdown: async () => '# 招标文件\n\n投标函格式见附件。',
  };
  const validResult = {
    items: [{ node_id: 'n1', content_mode: 'template-fill', source: null }],
  };
  const agentPayloads: Array<Record<string, any>> = [];
  const agentService = {
    runTask: async (payload: Record<string, any>) => {
      agentPayloads.push(payload);
      assert.throws(
        () => payload.validateOutput({ output_content: JSON.stringify({ items: [] }) }),
        /不符合结构要求/,
      );
      assert.deepEqual(
        payload.validateOutput({ output_content: JSON.stringify(validResult) }),
        validResult,
      );
      return {
        success: true,
        task_id: 'agent-task',
        title: payload.title,
        workspace_dir: '/tmp/workspace',
        output_file: payload.output_file,
        output_content: JSON.stringify(validResult),
        assistant_text: '',
        diff: [],
        session_id: 'session',
        retry_count: 0,
        retry_attempts: [],
        validation_result: validResult,
      };
    },
  };
  const { calls, updateTask } = makeUpdateTask();
  const runner = createOutlineNodeClassificationRunner({ store: store as any, agentService: agentService as any });
  await runner(makeContext(agentService, updateTask));

  assert.equal(planLoads, 1);
  assert.equal(agentPayloads.length, 1);
  const payload = agentPayloads[0];
  assert.equal(payload.title, '目录待分类节点自动分类');
  assert.equal(payload.output_file, CLASSIFICATION_OUTPUT_FILE);
  assert.equal(payload.summary_enabled, false);
  assert.equal(payload.max_retries, 1);
  assert.deepEqual(payload.files.map((file: any) => file.path), [
    FULL_OUTLINE_INPUT_FILE,
    UNCLASSIFIED_NODES_FILE,
    '招标原文（带行号）.md',
  ]);
  assert.match(payload.prompt, /待分类节点清单\.json/);
  assert.match(payload.prompt, /rule_basis/);
  assert.ok(payload.json_validation_schemas[CLASSIFICATION_OUTPUT_FILE]);
  assert.deepEqual(applied, validResult.items);
  assert.ok(calls.some((call) => call.partial.status === 'success'));
  const finalCall = calls.at(-1)!;
  assert.equal(finalCall.partial.status, 'success');
  assert.equal((finalCall.eventPatch?.technicalPlanPatch as any)?.outlineGenerationTask, plan.outlineGenerationTask);
  assert.equal(((finalCall.eventPatch as any)?.outlineData?.outline?.[1]?.contentMode), 'template-fill');
});

test('节点分类 runner：无待分类节点直接成功，不调用 Agent', async () => {
  const store = {
    loadTechnicalPlan: async () => ({
      outlineData: { outline: [{ id: '1', title: '技术方案', contentMode: 'ai-generate' }] },
    }),
    applyClassifiedOutlineNodes: async () => { throw new Error('不应回写'); },
    listTenderSourceDocxRelativePaths: async () => [],
    listTenderSourceFiles: async () => [],
    readTenderSourceMarkdown: async () => '',
    readTenderMarkdown: async () => '',
  };
  let agentCalled = false;
  const agentService = { runTask: async () => { agentCalled = true; throw new Error('不应调用'); } };
  const { calls, updateTask } = makeUpdateTask();
  const runner = createOutlineNodeClassificationRunner({ store: store as any, agentService: agentService as any });
  await runner(makeContext(agentService, updateTask));
  assert.equal(agentCalled, false);
  const success = calls.find((call) => call.partial.status === 'success');
  assert.ok(success);
  assert.match(String((success?.partial.logs as string[] | undefined)?.at(-1) || ''), /当前目录无待分类节点/);
  assert.deepEqual((success?.partial.stats as any)?.classification, { classified: 0 });
});

test('节点分类 runner：取消信号中止后不调用 Agent/回写', async () => {
  const controller = new AbortController();
  controller.abort(Object.assign(new Error('已取消'), { code: 'TASK_CANCELLED' }));
  let applied = false;
  const store = {
    loadTechnicalPlan: async () => ({
      outlineData: { outline: [{ id: 'n1', title: '投标函', contentMode: 'unclassified' }] },
    }),
    applyClassifiedOutlineNodes: async () => { applied = true; return { outlineData: null, outlineGenerationTask: undefined }; },
    listTenderSourceDocxRelativePaths: async () => [],
    listTenderSourceFiles: async () => [],
    readTenderSourceMarkdown: async () => '',
    readTenderMarkdown: async () => '# 招标文件',
  };
  const agentService = { runTask: async () => { throw new Error('不应调用'); } };
  const { updateTask } = makeUpdateTask();
  const runner = createOutlineNodeClassificationRunner({ store: store as any, agentService: agentService as any });
  await assert.rejects(() => runner(makeContext(agentService, updateTask, controller.signal)), /已取消/);
  assert.equal(applied, false);
});

test('节点分类 runner：新标记为工程附表时抽取原表规格并随分类结果写入', async () => {
  const plan: any = {
    outlineMode: 'response-file',
    outlineData: {
      outline: [
        { id: 'app', title: '劳动力计划表', contentMode: 'unclassified' },
      ],
    },
    outlineGenerationTask: { task_id: 'outline-1', type: 'outline-generation', status: 'success', stats: {} },
  };
  let appliedOptions: Record<string, any> | undefined;
  const store = {
    loadTechnicalPlan: async () => plan,
    applyClassifiedOutlineNodes: async (
      _projectId: number,
      _items: Array<Record<string, unknown>>,
      options?: Record<string, any>,
    ) => {
      appliedOptions = options;
      return { outlineData: plan.outlineData, outlineGenerationTask: plan.outlineGenerationTask };
    },
    listTenderSourceDocxRelativePaths: async () => [],
    listTenderSourceFiles: async () => [],
    readTenderSourceMarkdown: async () => '',
    readTenderMarkdown: async () => [
      '附表二 劳动力计划表',
      '| 工种 | 人数 |',
      '| --- | --- |',
      '| 电工 | 2 |',
      '| 合计 | 2 |',
      '表底说明：按施工阶段配置',
    ].join('\n'),
  };
  const validResult = {
    items: [{ node_id: 'app', content_mode: 'engineering-appendix', source: { start: 1, end: 7 } }],
  };
  const agentService = {
    runTask: async () => ({
      success: true,
      task_id: 'agent-task',
      title: '目录待分类节点自动分类',
      workspace_dir: '/tmp/workspace',
      output_file: CLASSIFICATION_OUTPUT_FILE,
      output_content: JSON.stringify(validResult),
      assistant_text: '',
      diff: [],
      session_id: 'session',
      retry_count: 0,
      retry_attempts: [],
      validation_result: validResult,
    }),
  };
  const { updateTask } = makeUpdateTask();
  const runner = createOutlineNodeClassificationRunner({ store: store as any, agentService: agentService as any });
  await runner(makeContext(agentService, updateTask));

  const patch = appliedOptions?.appendixSpecsPatch;
  assert.ok(patch?.app);
  assert.equal(patch.app.original_title, '附表二 劳动力计划表');
  assert.equal(patch.app.raw_text, '附表二 劳动力计划表\n表底说明：按施工阶段配置');
  assert.equal(patch.app.tables_2d.length, 1);
  assert.equal(patch.app.tables_2d[0].has_total_row, true);
});
