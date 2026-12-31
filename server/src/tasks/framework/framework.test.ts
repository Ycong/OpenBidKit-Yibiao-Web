import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildFrameworkPlan, sortFrameworkTasks, FRAMEWORK_CATEGORY_MAP } from './index';
import {
  isContentFrameworkV2Selected,
  isTwoColumnLayoutExportFormat,
  resolveLayoutExportFormat,
  runContentFrameworkV2,
} from './v2Runner';

const leaves = [
  { id: '1', title: '项目理解', contentMode: 'ai-generate' },
  { id: '2', title: '实施计划', contentMode: 'ai-generate' },
  { id: '3', title: '规则和页码', contentMode: 'rule-page' },
  { id: '4', title: '已标价清单', contentMode: 'priced-boq' },
  { id: '5', title: '商务模板', contentMode: 'template-fill' },
  { id: '6', title: '人工填写', contentMode: 'manual-fill' },
];

test('规则声明：分类与固定流程口径（业务表为 Web 适配补充）', () => {
  assert.equal(FRAMEWORK_CATEGORY_MAP.get('ai-generate')?.executorType, 'ai');
  assert.deepEqual(FRAMEWORK_CATEGORY_MAP.get('ai-generate')?.flowFlags, {
    needsRestoredDraft: true, joinAudit: true, joinTableCleanup: true, joinLayoutCheck: true,
  });
  assert.deepEqual(FRAMEWORK_CATEGORY_MAP.get('engineering-appendix')?.flowFlags, {
    needsRestoredDraft: false, joinAudit: true, joinTableCleanup: false, joinLayoutCheck: false,
  });
  assert.equal(FRAMEWORK_CATEGORY_MAP.get('rule-page')?.executorType, 'business-table');
  assert.equal(FRAMEWORK_CATEGORY_MAP.get('priced-boq')?.ruleSource, 'web-adapter');
  assert.equal(FRAMEWORK_CATEGORY_MAP.get('priced-boq')?.executorType, 'business-table');
  assert.equal(FRAMEWORK_CATEGORY_MAP.get('template-fill')?.executorType, 'template-fill');
  assert.equal(FRAMEWORK_CATEGORY_MAP.get('manual-fill')?.executorType, 'export-only');
});

test('buildFrameworkPlan：分类合并、导出类跳过、固定流程依赖与顺序', () => {
  const plan = buildFrameworkPlan(leaves, {
    mode: 'normal', hasOriginalPlan: false, hasRestoredDrafts: false, hasBidTemplate: false,
    tableRequirement: 'heavy', enableConsistencyAudit: true, layoutCheck: true,
  });
  const byId = new Map(plan.map((task) => [task.taskId, task]));
  assert.deepEqual(byId.get('cat:ai-generate')?.targetNodeIds, ['1', '2']);
  assert.ok(byId.get('cat:rule-page'));
  assert.ok(byId.get('cat:priced-boq'));
  assert.ok(byId.get('cat:template-fill'));
  assert.ok(!byId.has('cat:manual-fill'));
  assert.ok(!byId.has('flow:restore'));
  assert.ok(!byId.has('flow:table-cleanup'));
  assert.ok(byId.has('flow:audit'));
  assert.ok(byId.has('flow:layout-check'));
  assert.ok(byId.has('flow:word-convert'));
  assert.ok(!byId.has('flow:business-render'));
  assert.deepEqual(byId.get('flow:audit')?.dependsOnTaskIds.sort(), ['cat:ai-generate']);
  assert.equal(byId.get('flow:layout-check')?.executorType, 'web-layout');
  assert.equal(byId.get('flow:audit')?.executorType, 'web-consistency');
  // 拓扑排序：所有依赖都先于任务出现
  const index = new Map(plan.map((task, i) => [task.taskId, i]));
  for (const task of plan) {
    for (const dep of task.dependsOnTaskIds) {
      if (index.has(dep)) assert.ok(index.get(dep)! < index.get(task.taskId)!, `${dep} 应先于 ${task.taskId}`);
    }
  }
});

test('buildFrameworkPlan：原方案还原 / 去表格 / 商务回填按上下文启用', () => {
  const restore = buildFrameworkPlan(leaves, {
    mode: 'normal', hasOriginalPlan: true, hasRestoredDrafts: false, hasBidTemplate: true,
    tableRequirement: 'none', enableConsistencyAudit: false, layoutCheck: false,
  });
  const byId = new Map(restore.map((task) => [task.taskId, task]));
  assert.ok(byId.has('flow:restore'));
  assert.equal(byId.get('flow:restore')?.executorType, 'web-restore');
  assert.ok(byId.get('cat:ai-generate')?.dependsOnTaskIds.includes('flow:restore'));
  assert.ok(restore.findIndex((task) => task.taskId === 'flow:restore')
    < restore.findIndex((task) => task.taskId === 'cat:ai-generate'));
  assert.ok(byId.has('flow:table-cleanup'));
  assert.equal(byId.get('flow:table-cleanup')?.executorType, 'web-table-cleanup');
  assert.ok(!byId.has('flow:audit'));
  assert.ok(!byId.has('flow:layout-check'));
  assert.ok(byId.has('flow:business-render'));
  assert.deepEqual(byId.get('flow:table-cleanup')?.dependsOnTaskIds.sort(), ['cat:ai-generate']);
  assert.deepEqual(byId.get('flow:business-render')?.targetNodeIds, ['5']);
  const restored = buildFrameworkPlan(leaves, {
    mode: 'normal', hasOriginalPlan: true, hasRestoredDrafts: true, hasBidTemplate: false,
    tableRequirement: 'heavy', enableConsistencyAudit: false, layoutCheck: true,
  });
  assert.ok(!restored.some((task) => task.taskId === 'flow:restore'));
});

test('buildFrameworkPlan：原方案覆盖审计启用并排在一致性审计前', () => {
  const covered = buildFrameworkPlan(leaves, {
    mode: 'normal', hasOriginalPlan: true, hasRestoredDrafts: true, hasBidTemplate: false,
    tableRequirement: 'heavy', enableConsistencyAudit: true,
    enableOriginalPlanCoverageAudit: true, layoutCheck: true,
  });
  const byId = new Map(covered.map((task) => [task.taskId, task]));
  assert.ok(byId.has('flow:original-coverage'));
  assert.equal(byId.get('flow:original-coverage')?.executorType, 'web-original-coverage');
  assert.deepEqual(byId.get('flow:original-coverage')?.targetNodeIds, ['1', '2']);
  assert.deepEqual(byId.get('flow:original-coverage')?.dependsOnTaskIds.sort(), ['cat:ai-generate']);
  assert.deepEqual(byId.get('flow:audit')?.dependsOnTaskIds, ['flow:original-coverage']);
  assert.ok(covered.findIndex((task) => task.taskId === 'flow:original-coverage')
    < covered.findIndex((task) => task.taskId === 'flow:audit'));
  const disabled = buildFrameworkPlan(leaves, {
    mode: 'normal', hasOriginalPlan: true, hasRestoredDrafts: true, hasBidTemplate: false,
    tableRequirement: 'heavy', enableConsistencyAudit: true,
    enableOriginalPlanCoverageAudit: false, layoutCheck: true,
  });
  assert.ok(!disabled.some((task) => task.taskId === 'flow:original-coverage'));
});

test('buildFrameworkPlan：工程附表不参与还原/覆盖/去表格/留白但参与一致性审计', () => {
  const mixedLeaves = [
    { id: '1', title: '项目理解', contentMode: 'ai-generate' },
    { id: 'app-1', title: '主要施工设备表', contentMode: 'engineering-appendix' },
  ];
  const plan = buildFrameworkPlan(mixedLeaves, {
    mode: 'normal', hasOriginalPlan: true, hasRestoredDrafts: false, hasBidTemplate: false,
    tableRequirement: 'none', enableConsistencyAudit: true,
    enableOriginalPlanCoverageAudit: true, layoutCheck: true,
  });
  const byId = new Map(plan.map((task) => [task.taskId, task]));
  assert.ok(byId.has('cat:engineering-appendix'));
  assert.deepEqual(byId.get('flow:restore')?.targetNodeIds, ['1']);
  assert.deepEqual(byId.get('flow:original-coverage')?.targetNodeIds, ['1']);
  assert.deepEqual(byId.get('flow:audit')?.targetNodeIds.sort(), ['1', 'app-1']);
  assert.deepEqual(byId.get('flow:table-cleanup')?.targetNodeIds, ['1']);
  assert.deepEqual(byId.get('flow:layout-check')?.targetNodeIds, ['1']);
  assert.ok(!byId.get('cat:engineering-appendix')?.dependsOnTaskIds.includes('flow:restore'));
});

test('sortFrameworkTasks 检测循环依赖', () => {
  assert.throws(() => sortFrameworkTasks([
    { taskId: 'a', kind: 'flow', ruleId: 'a', label: 'a', executorType: 'x', outputKind: 'none', targetNodeIds: [], dependsOnTaskIds: ['b'] },
    { taskId: 'b', kind: 'flow', ruleId: 'b', label: 'b', executorType: 'x', outputKind: 'none', targetNodeIds: [], dependsOnTaskIds: ['a'] },
  ]), /循环/);
});

test('isContentFrameworkV2Selected：payload / 项目选项 / v2 暂停恢复', () => {
  assert.equal(isContentFrameworkV2Selected({}, {}), false);
  assert.equal(isContentFrameworkV2Selected({}, { contentFramework: 'v2' }), true);
  assert.equal(isContentFrameworkV2Selected({ contentGenerationOptions: { contentFramework: 'v2' } }, {}), true);
  assert.equal(isContentFrameworkV2Selected({ contentGenerationRuntime: { frameworkVersion: 'v2' } }, { resume: true }), true);
  assert.equal(isContentFrameworkV2Selected({ contentGenerationRuntime: {} }, { resume: true }), false);
});

test('resolveLayoutExportFormat / isTwoColumnLayoutExportFormat：试导出优先当前配置并识别双栏', () => {
  const configured = { page: { orientation: 'landscape', two_column: true } };
  const legacyPlan = { exportFormat: { page: { orientation: 'portrait', two_column: false } } };
  assert.deepEqual(resolveLayoutExportFormat({ export_format: configured }, legacyPlan), configured);
  assert.deepEqual(resolveLayoutExportFormat({}, legacyPlan), legacyPlan.exportFormat);
  assert.equal(resolveLayoutExportFormat({}, {}), null);
  assert.equal(isTwoColumnLayoutExportFormat(configured), true);
  assert.equal(isTwoColumnLayoutExportFormat({ page: { orientation: 'portrait', two_column: true } }), false);
  assert.equal(isTwoColumnLayoutExportFormat({ page: { orientation: 'landscape', two_column: false } }), false);
  assert.equal(isTwoColumnLayoutExportFormat(null), false);
});

// ---- v2 runner 最小端到端（假 AI / 假 store） ----
function buildV2Context(options: { workflowKind?: string; frameworkFlag?: string; originalPlanMarkdown?: string } = {}) {
  let plan: Record<string, any> = {
    workflowKind: options.workflowKind || 'technical-plan',
    step: 'content-edit',
    outlineMode: 'aligned',
    outlineData: {
      outline: [
        { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
        { id: '2', title: '实施计划', description: '计划', contentMode: 'ai-generate' },
        { id: '3', title: '规则和页码', description: '规则', contentMode: 'rule-page' },
      ],
    },
    globalFacts: [{ id: 'g', title: '工期', content: '180 天' }],
    globalFactsTask: { status: 'success' },
    projectOverview: '项目概述',
    techRequirements: '技术要求',
    bidAnalysisTasks: {},
    contentGenerationSections: {},
    contentGenerationPlans: {},
    contentGenerationOptions: options.frameworkFlag ? { contentFramework: options.frameworkFlag } : undefined,
    bidSectionMode: 'single',
  };
  const updates: Array<Record<string, any>> = [];
  const ctx: any = {
    projectId: 7,
    prisma: { project: { findUnique: async () => ({ ownerId: 1, subjectReplacements: [], bidderName: '我方公司' }) } },
    aiService: {
      getConfig: () => ({ concurrency_limit: 2 }),
      isImageModelAvailable: () => false,
      chat: async (request: any) => {
        const isTable = String(request.logTitle || '').includes('商务表格') || String(request.messages?.[1]?.content || '').includes('规则和页码');
        if (isTable) return '| 序号 | 评审因素 | 招标要求 | 响应说明 | 页码 |\n| --- | --- | --- | --- | --- |\n| 1 | 工期 | 180 天 | 满足 | 【待填写：页码】';
        return '本章正文内容。';
      },
      collectJsonResponse: async () => ({
        writing_focus: '聚焦项目理解', knowledge: { item_ids: [] }, facts: { titles: [] }, table: { needed: false, purpose: '' },
      }),
      requestJson: async () => ({}),
      parseJsonResponseContent: async () => ({}),
      listModels: async () => ({}),
      generateImage: undefined,
    },
    agentService: undefined,
    workspaceStore: {
      loadTechnicalPlan: async () => plan,
      updateTechnicalPlan: async (partial: Record<string, any>) => { plan = { ...plan, ...partial }; return plan; },
      readOriginalPlanMarkdown: async () => options.originalPlanMarkdown || '',
      readTenderMarkdown: async () => '',
    },
    knowledgeBaseService: {},
    config: {},
    updateTask: async (partial: Record<string, any>) => { updates.push(partial); return partial as any; },
    payload: { contentFramework: 'v2', generationOptions: { tableRequirement: 'heavy', enableConsistencyAudit: false, useMermaidImages: false, useHtmlImages: false, useAiImages: false } },
    taskControl: { queueScopeId: 'q', pauseRequested: false, isPauseRequested: () => false, requestPause: async () => ({}) },
    previousState: plan,
  };
  return { ctx, getPlan: () => plan, updates };
}

function buildStoredRestoredPlan(sourceIds: string[], optimized = false) {
  return {
    plan_version: 4,
    table_requirement: 'heavy',
    updated_at: '2026-12-31T00:00:00.000Z',
    plan: {
      writing_focus: '聚焦本章节',
      knowledge: { item_ids: [] },
      facts: { titles: [] },
      table: { needed: false, purpose: '' },
      original_material: {
        restored: true,
        optimized,
        source_ids: sourceIds,
        source_titles: sourceIds.map((sourceId) => `标题${sourceId}`),
        source_hashes: [],
        restored_chars: 20,
        restored_at: '2026-12-30T00:00:00.000Z',
        ...(optimized ? { optimized_at: '2026-12-31T01:00:00.000Z' } : {}),
      },
    },
  };
}

test('runContentFrameworkV2：假 AI 生成两个正文与一个商务表并成功收尾', async () => {
  const { ctx, getPlan, updates } = buildV2Context();
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  const finalPlan = getPlan();
  assert.equal(finalPlan.contentGenerationSections['1'].status, 'success');
  assert.equal(finalPlan.contentGenerationSections['1'].content, '本章正文内容。');
  assert.equal(finalPlan.contentGenerationSections['2'].status, 'success');
  assert.equal(finalPlan.contentGenerationSections['3'].status, 'success');
  assert.match(finalPlan.contentGenerationSections['3'].content, /\| 序号 \|/);
  assert.equal(finalPlan.contentGenerationRuntime, undefined);
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'success');
  assert.equal(finalUpdate.progress, 100);
});

test('runContentFrameworkV2：取消信号中止当前生成并保留已完成小节', async () => {
  const { ctx, getPlan, updates } = buildV2Context();
  const plan = getPlan();
  plan.outlineData.outline = plan.outlineData.outline.slice(0, 2);
  const controller = new AbortController();
  (ctx.taskControl as Record<string, unknown>).signal = controller.signal;
  const seenSignals: unknown[] = [];
  let generationCalls = 0;
  ctx.aiService.chat = async (request: Record<string, any>) => {
    generationCalls += 1;
    seenSignals.push(request.signal);
    if (generationCalls === 1) return '第一节已完成的正文。';
    const cancelled = Object.assign(new Error('P1-5 注入任务取消'), { code: 'TASK_CANCELLED' });
    controller.abort(cancelled);
    throw cancelled;
  };
  await assert.rejects(
    () => runContentFrameworkV2(ctx, async () => { throw new Error('不应回退 legacy'); }),
    /P1-5 注入任务取消/,
  );
  const finalPlan = getPlan();
  assert.equal(finalPlan.contentGenerationSections['1'].status, 'success');
  assert.equal(finalPlan.contentGenerationSections['1'].content, '第一节已完成的正文。');
  assert.equal(finalPlan.contentGenerationSections['2'], undefined);
  assert.equal(finalPlan.contentGenerationRuntime?.frameworkVersion, 'v2');
  assert.equal(seenSignals.length, 2);
  assert.ok(seenSignals.every((signal) => signal === controller.signal));
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'error');
  assert.match(finalUpdate.error, /P1-5 注入任务取消/);
});

test('runContentFrameworkV2：Agent 覆盖修复异常时从已落盘 partial output 恢复', async () => {
  const originalPlanMarkdown = ['# 项目理解', '我们充分理解本项目的建设目标与实施要求。'].join('\n');
  const { ctx, getPlan, updates } = buildV2Context({
    workflowKind: 'existing-plan-expansion',
    originalPlanMarkdown,
  });
  const plan = getPlan();
  plan.originalPlanFile = { fileName: '原方案.docx', contentHash: 'hash-original' };
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
  ];
  plan.contentGenerationPlans = { '1': buildStoredRestoredPlan(['P001'], true) };
  plan.contentGenerationSections = {
    '1': {
      id: '1',
      title: '项目理解',
      status: 'success',
      content: '已还原并优化的项目理解正文。',
      updated_at: '2026-12-31T02:00:00.000Z',
    },
  };
  ctx.payload.generationOptions.enableOriginalPlanCoverageAudit = true;
  ctx.payload.generationOptions.originalPlanCoverageRepairMode = 'agent';
  let agentCalls = 0;
  ctx.agentService = {
    runTask: async (request: Record<string, any>) => {
      agentCalls += 1;
      const planFile = (request.files || []).find((file: any) => file.path === 'technical-plan.md');
      assert.ok(planFile);
      const partialOutput = String(planFile.content).replace(
        '已还原并优化的项目理解正文。\n<!-- yibiao-section-end id="1" -->',
        '已还原并优化的项目理解正文。\n\n从异常落盘文件恢复的补充内容。\n<!-- yibiao-section-end id="1" -->',
      );
      const error = Object.assign(new Error('Agent 执行中断'), {
        agentTaskId: 'agent-partial-1',
        agentOutputFile: 'technical-plan.md',
        agentPartialOutput: partialOutput,
      });
      throw error;
    },
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(agentCalls, 1);
  const finalPlan = getPlan();
  assert.match(finalPlan.contentGenerationSections['1'].content, /从异常落盘文件恢复的补充内容/);
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'success');
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('原方案覆盖 Agent 输出已从异常恢复的已落盘文件读取')));
});

test('runContentFrameworkV2：工程附表读取原表规格并按表格生成且不被去表格', async () => {
  const { ctx, getPlan, updates } = buildV2Context();
  const plan = getPlan();
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
    { id: 'app-1', title: '拟投入本工程的主要施工设备表', description: '按招标原表编制', contentMode: 'engineering-appendix' },
  ];
  const spec = {
    node_id: 'app-1',
    original_title: '附表一 拟投入本工程的主要施工设备表',
    raw_text: '注：设备进场前须提供检定证书。',
    tables_2d: [{
      logical_col_count: 3,
      header_row_count: 1,
      has_total_row: true,
      rows: [
        [{ text: '序号' }, { text: '设备名称' }, { text: '数量（台）' }],
        [{ text: '1' }, { text: '履带式挖掘机' }, { text: '4' }],
        [{ text: '合计' }, { text: '—' }, { text: '4' }],
      ],
    }],
  };
  ctx.workspaceStore.readAppendixSpecs = async () => ({ 'app-1': spec });
  ctx.payload.generationOptions.tableRequirement = 'none';
  const chatCalls: any[] = [];
  ctx.aiService.chat = async (request: any) => {
    chatCalls.push(request);
    if (String(request.logTitle || '').includes('app-1')) {
      return '| 序号 | 设备名称 | 数量（台） |\n| --- | --- | --- |\n| 1 | 履带式挖掘机 | 4 |\n| 合计 | — | 4 |';
    }
    return '普通正文。';
  };
  await runContentFrameworkV2(ctx, async () => { throw new Error('不应回退 legacy'); });
  const appendixCall = chatCalls.find((request) => String(request.logTitle || '').includes('app-1'));
  assert.ok(appendixCall);
  const prompt = (appendixCall.messages || []).map((message: any) => message.content).join('\n');
  assert.match(prompt, /招标原件工程附表原表规格（本小节表格的权威依据）/);
  assert.match(prompt, /逻辑列数 3，表头行数 1，含预置合计行/);
  assert.match(prompt, /履带式挖掘机/);
  assert.match(prompt, /必须使用 Markdown 表格输出/);
  assert.ok(!chatCalls.some((request) => String(request.logTitle || '').includes('正文去表格-app-1')));
  const finalAppendix = getPlan().contentGenerationSections['app-1'];
  assert.equal(finalAppendix.status, 'success');
  assert.match(finalAppendix.content, /\| 序号 \| 设备名称 \| 数量（台） \|/);
  assert.match(finalAppendix.content, /\| 合计 \| — \| 4 \|/);
  const finalUpdate = updates.at(-1) as any;
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('工程附表原表规格已加载：1/1 个节点。')));
  assert.equal(finalUpdate.status, 'success');
});

test('runContentFrameworkV2：一致性 Agent 修复仍回退 legacy 且不写状态', async () => {
  const { ctx, updates } = buildV2Context();
  ctx.payload.generationOptions.enableConsistencyAudit = true;
  ctx.payload.generationOptions.consistencyRepairMode = 'agent';
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 1);
  assert.ok(updates.some((item) => String(item.logs?.[0] || '').includes('一致性 Agent 修复')));
});

test('runContentFrameworkV2：覆盖审计普通模式对 partial/missing 执行局部补写', async () => {
  const originalPlanMarkdown = [
    '# 项目理解',
    '我们充分理解本项目的建设目标与实施要求。',
    '',
    '# 实施计划',
    '项目将分三个阶段实施，确保进度与质量受控。',
  ].join('\n');
  const { ctx, getPlan, updates } = buildV2Context({ workflowKind: 'existing-plan-expansion', originalPlanMarkdown });
  const plan = getPlan();
  plan.originalPlanFile = { fileName: '原方案.docx', contentHash: 'hash-original' };
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
    { id: '2', title: '实施计划', description: '实施计划', contentMode: 'ai-generate' },
  ];
  plan.contentGenerationPlans = {
    '1': buildStoredRestoredPlan(['P001'], true),
    '2': buildStoredRestoredPlan(['P002'], true),
  };
  plan.contentGenerationSections = {
    '1': { id: '1', title: '项目理解', status: 'success', content: '已还原并优化的项目理解正文。', updated_at: '2026-12-31T02:00:00.000Z' },
    '2': { id: '2', title: '实施计划', status: 'success', content: '已还原并优化的实施计划正文。', updated_at: '2026-12-31T02:00:00.000Z' },
  };
  ctx.payload.generationOptions.enableOriginalPlanCoverageAudit = true;
  ctx.payload.generationOptions.originalPlanCoverageRepairMode = 'normal';
  const calls: any[] = [];
  ctx.aiService.collectJsonResponse = async (request: Record<string, any>) => {
    calls.push(request);
    const title = String(request.logTitle || '');
    if (title.startsWith('原方案覆盖审计-1-')) {
      return {
        items: [{
          source_id: 'P001', node_id: '1', status: 'missing',
          missing_points: ['建设目标与实施要求'], repair_suggestion: '补充建设目标和实施要求',
        }],
      };
    }
    if (title.startsWith('原方案覆盖审计-2-')) {
      return { items: [{ source_id: 'P002', node_id: '2', status: 'covered', missing_points: [], repair_suggestion: '' }] };
    }
    if (title.startsWith('原方案覆盖修复-1-')) {
      return { operation: 'insert', anchor: 'end', target_text: '', content: '补充的建设目标与实施要求。' };
    }
    return {};
  };
  ctx.aiService.chat = async () => {
    throw new Error('覆盖审计阶段不应调用正文生成');
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(calls.length, 3);
  assert.equal(calls.filter((request) => String(request.logTitle || '').startsWith('原方案覆盖审计-')).length, 2);
  assert.equal(calls.filter((request) => String(request.logTitle || '').startsWith('原方案覆盖修复-')).length, 1);
  const finalPlan = getPlan();
  assert.match(finalPlan.contentGenerationSections['1'].content, /已还原并优化的项目理解正文/);
  assert.match(finalPlan.contentGenerationSections['1'].content, /补充的建设目标与实施要求。/);
  assert.equal(finalPlan.contentGenerationSections['2'].content, '已还原并优化的实施计划正文。');
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'success');
  assert.deepEqual(finalUpdate.stats.content.original_coverage, {
    audit_total: 2, audit_completed: 2, issue_count: 1, conflict_count: 0,
    repair_total: 1, repaired_count: 1, failed_count: 0,
  });
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('原方案覆盖审计已启用：普通修复。')));
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('开始原方案覆盖审计：2 个已还原小节。')));
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('原方案覆盖修复完成：1 项目理解，应用 1 个局部补写')));
});

test('runContentFrameworkV2：覆盖审计来源段冲突传入一致性审计与修复', async () => {
  const originalPlanMarkdown = [
    '# 项目理解',
    '我们充分理解本项目的建设目标与实施要求。',
    '',
    '# 售后服务',
    '质保期内提供三年免费质保与7×24小时响应，重大故障24小时内提出解决方案并组织实施。',
  ].join('\n');
  const { ctx, getPlan, updates } = buildV2Context({ workflowKind: 'existing-plan-expansion', originalPlanMarkdown });
  const plan = getPlan();
  plan.originalPlanFile = { fileName: '原方案.docx', contentHash: 'hash-original' };
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
    { id: '2', title: '售后服务', description: '售后服务承诺', contentMode: 'ai-generate' },
  ];
  plan.contentGenerationPlans = {
    '1': buildStoredRestoredPlan(['P001'], true),
    '2': buildStoredRestoredPlan(['P002'], true),
  };
  plan.contentGenerationSections = {
    '1': { id: '1', title: '项目理解', status: 'success', content: '已还原并优化的项目理解正文。', updated_at: '2026-12-31T02:00:00.000Z' },
    '2': { id: '2', title: '售后服务', status: 'success', content: '本工程提供三年免费质保与7×24小时响应；重大故障不予处理。', updated_at: '2026-12-31T02:00:00.000Z' },
  };
  ctx.payload.generationOptions.enableConsistencyAudit = true;
  ctx.payload.generationOptions.enableOriginalPlanCoverageAudit = true;
  ctx.payload.generationOptions.originalPlanCoverageRepairMode = 'normal';
  const calls: any[] = [];
  let consistencyAuditRequest: any = null;
  let consistencyRepairRequest: any = null;
  ctx.aiService.collectJsonResponse = async (request: Record<string, any>) => {
    calls.push(request);
    const title = String(request.logTitle || '');
    if (title.startsWith('原方案覆盖审计-1-')) {
      return { items: [{ source_id: 'P001', node_id: '1', status: 'covered', missing_points: [], repair_suggestion: '' }] };
    }
    if (title.startsWith('原方案覆盖审计-2-')) {
      return {
        items: [{
          source_id: 'P002', node_id: '2', status: 'conflict',
          missing_points: ['重大故障处理承诺与来源段相反'],
          repair_suggestion: '应删除“重大故障不予处理”并保留来源段的24小时承诺',
        }],
      };
    }
    if (title.startsWith('一致性审计-')) {
      consistencyAuditRequest = request;
      return {
        conflicts: [{
          section_id: '2', fact_title: '原方案来源段 售后服务', evidence: '重大故障不予处理。',
          reason: '与原方案来源段 P002 的24小时提出解决方案并组织实施承诺矛盾', severity: 'high',
        }],
      };
    }
    if (title.startsWith('一致性修复-')) {
      consistencyRepairRequest = request;
      return {
        patches: [{
          section_id: '2', start_line: 1, end_line: 1,
          old_text: '重大故障不予处理', new_text: '重大故障24小时内提出解决方案并组织实施',
          reason: '消除与原方案来源段P002的冲突',
        }],
      };
    }
    throw new Error(`覆盖冲突测试未预期调用：${title}`);
  };
  ctx.aiService.chat = async () => {
    throw new Error('覆盖冲突进入一致性修复时不应重新生成正文');
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(calls.filter((request) => String(request.logTitle || '').startsWith('原方案覆盖审计-')).length, 2);
  assert.equal(calls.filter((request) => String(request.logTitle || '').startsWith('一致性审计-')).length, 1);
  assert.equal(calls.filter((request) => String(request.logTitle || '').startsWith('一致性修复-')).length, 1);
  const auditMessages = (consistencyAuditRequest.messages || []).map((message: any) => String(message.content || '')).join('\n');
  assert.match(auditMessages, /原方案覆盖审计发现的来源段冲突/);
  assert.match(auditMessages, /P002/);
  assert.match(auditMessages, /质保期内提供三年免费质保与7×24小时响应，重大故障24小时内提出解决方案并组织实施。/);
  assert.match(auditMessages, /覆盖审计说明：重大故障处理承诺与来源段相反/);
  const repairMessages = (consistencyRepairRequest.messages || []).map((message: any) => String(message.content || '')).join('\n');
  assert.match(repairMessages, /原方案覆盖审计发现的来源段冲突/);
  assert.match(repairMessages, /P002/);
  assert.match(repairMessages, /11\. 下方提供了“原方案覆盖审计发现的来源段冲突”/);
  const finalPlan = getPlan();
  assert.match(finalPlan.contentGenerationSections['2'].content, /重大故障24小时内提出解决方案并组织实施/);
  assert.doesNotMatch(finalPlan.contentGenerationSections['2'].content, /重大故障不予处理/);
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'success');
  assert.equal(finalUpdate.stats.content.original_coverage.conflict_count, 1);
  assert.equal(finalUpdate.stats.content.audit_source_conflict_total, 1);
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('已记录并传给全文一致性审计')));
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('一致性审计将参考原方案覆盖审计来源段冲突 1 条。')));
});

test('runContentFrameworkV2：覆盖审计 Agent 模式调用文件任务并回写修改小节', async () => {
  const originalPlanMarkdown = [
    '# 项目理解',
    '我们充分理解本项目的建设目标与实施要求。',
    '',
    '# 实施计划',
    '项目将分三个阶段实施，确保进度与质量受控。',
  ].join('\n');
  const { ctx, getPlan, updates } = buildV2Context({ workflowKind: 'existing-plan-expansion', originalPlanMarkdown });
  const plan = getPlan();
  plan.originalPlanFile = { fileName: '原方案.docx', contentHash: 'hash-original' };
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
    { id: '2', title: '实施计划', description: '实施计划', contentMode: 'ai-generate' },
  ];
  plan.contentGenerationPlans = {
    '1': buildStoredRestoredPlan(['P001'], true),
    '2': buildStoredRestoredPlan(['P002'], true),
  };
  plan.contentGenerationSections = {
    '1': { id: '1', title: '项目理解', status: 'success', content: '已还原并优化的项目理解正文。', updated_at: '2026-12-31T02:00:00.000Z' },
    '2': { id: '2', title: '实施计划', status: 'success', content: '已还原并优化的实施计划正文。', updated_at: '2026-12-31T02:00:00.000Z' },
  };
  ctx.payload.generationOptions.enableOriginalPlanCoverageAudit = true;
  ctx.payload.generationOptions.originalPlanCoverageRepairMode = 'agent';
  ctx.workspaceStore.readAppendixSpecs = async () => ({
    'appendix-test': {
      node_id: 'appendix-test',
      original_title: '附表一 设备表',
      raw_text: '附表一 设备表',
      tables_2d: [{ rows: [[{ text: '设备名称', rowspan: 1, colspan: 2 }]], logical_col_count: 2, header_row_count: 1, has_total_row: false }],
    },
  });
  const agentCalls: any[] = [];
  ctx.agentService = {
    runTask: async (request: Record<string, any>) => {
      agentCalls.push(request);
      const files = Array.isArray(request.files) ? request.files : [];
      const sourceFile = files.find((file: any) => file.path === 'original-coverage-sources.md');
      const planFile = files.find((file: any) => file.path === 'technical-plan.md');
      const appendixFile = files.find((file: any) => file.path === '材料/招标附表原表二维结构.json');
      assert.ok(sourceFile);
      assert.ok(planFile);
      assert.ok(appendixFile);
      assert.match(String(appendixFile.content || ''), /"appendix-test"/);
      const repaired = String(planFile.content || '').replace(
        '已还原并优化的项目理解正文。\n<!-- yibiao-section-end id="1" -->',
        '已还原并优化的项目理解正文。\n\nAgent 补回的项目理解内容。\n<!-- yibiao-section-end id="1" -->',
      );
      return {
        success: true,
        status: 'success',
        task_id: 'agent-task-1',
        session_id: 'agent-session-1',
        output_content: repaired,
      };
    },
  };
  ctx.aiService.collectJsonResponse = async () => {
    throw new Error('Agent 模式不应调用普通覆盖审计模型');
  };
  ctx.aiService.chat = async () => {
    throw new Error('覆盖审计阶段不应调用正文生成');
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(agentCalls.length, 1);
  const agentRequest = agentCalls[0];
  assert.equal(agentRequest.output_file, 'technical-plan.md');
  assert.match(String(agentRequest.prompt || ''), /原方案覆盖修复/);
  const sourceMarkdown = String((agentRequest.files || []).find((file: any) => file.path === 'original-coverage-sources.md')?.content || '');
  const planMarkdown = String((agentRequest.files || []).find((file: any) => file.path === 'technical-plan.md')?.content || '');
  const appendixMaterial = String((agentRequest.files || []).find((file: any) => file.path === '材料/招标附表原表二维结构.json')?.content || '');
  assert.match(appendixMaterial, /"appendix-test"/);
  assert.match(sourceMarkdown, /## 1 项目理解/);
  assert.match(sourceMarkdown, /<source id="P001">/);
  assert.match(planMarkdown, /yibiao-section-start id="1" title="项目理解"/);
  assert.match(planMarkdown, /yibiao-section-end id="1"/);
  assert.match(planMarkdown, /yibiao-section-start id="2" title="实施计划"/);
  const finalPlan = getPlan();
  assert.match(finalPlan.contentGenerationSections['1'].content, /Agent 补回的项目理解内容/);
  assert.equal(finalPlan.contentGenerationSections['2'].content, '已还原并优化的实施计划正文。');
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'success');
  assert.deepEqual(finalUpdate.stats.content.original_coverage, {
    mode: 'agent', audit_total: 2, audit_completed: 2, issue_count: 0, conflict_count: 0,
    repair_total: 2, repaired_count: 1, failed_count: 0,
    agent_step_total: 5, agent_step_completed: 5, agent_step_label: '原方案覆盖 Agent 修复完成',
  });
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('原方案覆盖审计已启用：Agent 修复。')));
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('开始 Agent 原方案覆盖修复：共 2 个已还原小节。')));
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('原方案覆盖 Agent 修复完成：已回写 1 个小节（1）。')));
});

test('runContentFrameworkV2：已有方案扩写读取原方案还原并基于底稿优化扩写', async () => {
  const originalPlanMarkdown = [
    '# 项目理解',
    '我们充分理解本项目的建设目标与实施要求。',
    '',
    '# 实施计划',
    '项目将分三个阶段实施，确保进度与质量受控。',
    '',
    '# 其他说明',
    '这一段不会分配给目录小节。',
  ].join('\n');
  const { ctx, getPlan, updates } = buildV2Context({ workflowKind: 'existing-plan-expansion', originalPlanMarkdown });
  const plan = getPlan();
  plan.originalPlanFile = { fileName: '原方案.docx', contentHash: 'hash-original' };
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
    { id: '2', title: '实施计划', description: '实施计划', contentMode: 'ai-generate' },
  ];
  const restoreRequests: any[] = [];
  const chatRequests: any[] = [];
  ctx.aiService.collectJsonResponse = async (request: Record<string, any>) => {
    if (String(request.logTitle || '').includes('原方案')) {
      restoreRequests.push(request);
      return {
        assignments: [
          { node_id: '1', source_ids: ['P001'] },
          { node_id: '2', source_ids: ['P002'] },
        ],
      };
    }
    return {
      writing_focus: '聚焦本章节',
      knowledge: { item_ids: [] },
      facts: { titles: [] },
      table: { needed: false, purpose: '' },
    };
  };
  ctx.aiService.chat = async (request: Record<string, any>) => {
    chatRequests.push(request);
    return '优化后的正文内容。';
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(restoreRequests.length, 1);
  const restorePrompt = (restoreRequests[0].messages || []).map((message: any) => String(message.content || '')).join('\n');
  assert.match(restorePrompt, /<original_segment id="P001">/);
  assert.match(restorePrompt, /node_id: 1/);
  assert.equal(chatRequests.length, 2);
  for (const request of chatRequests) {
    const prompt = (request.messages || []).map((message: any) => String(message.content || '')).join('\n');
    assert.match(prompt, /已还原正文底稿/);
    assert.match(String(request.logTitle || ''), /原方案优化扩写/);
  }
  const finalPlan = getPlan();
  assert.equal(finalPlan.contentGenerationSections['1'].status, 'success');
  assert.equal(finalPlan.contentGenerationSections['1'].content, '优化后的正文内容。');
  assert.deepEqual(finalPlan.contentGenerationPlans['1'].plan.original_material.source_ids, ['P001']);
  assert.equal(finalPlan.contentGenerationPlans['1'].plan.original_material.optimized, true);
  assert.deepEqual(finalPlan.contentGenerationPlans['2'].plan.original_material.source_ids, ['P002']);
  assert.equal(finalPlan.contentGenerationPlans['2'].plan.original_material.optimized, true);
  const finalUpdate = updates.at(-1) as any;
  assert.equal(finalUpdate.status, 'success');
  assert.equal(finalUpdate.stats.content.original_restoration.total_segments, 3);
  assert.equal(finalUpdate.stats.content.original_restoration.restored_segments, 2);
  assert.equal(finalUpdate.stats.content.original_restoration.restored_images, 0);
  assert.ok(finalUpdate.stats.content.original_restoration.rate > 0 && finalUpdate.stats.content.original_restoration.rate < 100);
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('原方案还原完成：已还原 2 个小节，未分配原文段 1 个')));
  assert.ok((finalUpdate.logs || []).some((line: string) => line.includes('原方案还原率')));
});

test('runContentFrameworkV2：已还原但缺正文时直接重建底稿再优化，不重复请求还原映射', async () => {
  const originalPlanMarkdown = [
    '# 项目理解',
    '我们充分理解本项目的建设目标与实施要求。',
    '',
    '# 实施计划',
    '项目将分三个阶段实施，确保进度与质量受控。',
  ].join('\n');
  const { ctx, getPlan, updates } = buildV2Context({ workflowKind: 'existing-plan-expansion', originalPlanMarkdown });
  const plan = getPlan();
  plan.originalPlanFile = { fileName: '原方案.docx', contentHash: 'hash-original' };
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
    { id: '2', title: '实施计划', description: '实施计划', contentMode: 'ai-generate' },
  ];
  plan.contentGenerationPlans = {
    '1': buildStoredRestoredPlan(['P001']),
    '2': buildStoredRestoredPlan(['P002']),
  };
  plan.contentGenerationSections = {
    '1': { id: '1', title: '项目理解', status: 'success', content: '', updated_at: '2026-12-30T00:00:00.000Z' },
    '2': { id: '2', title: '实施计划', status: 'success', content: '', updated_at: '2026-12-30T00:00:00.000Z' },
  };
  let jsonCalls = 0;
  ctx.aiService.collectJsonResponse = async () => {
    jsonCalls += 1;
    return {};
  };
  const chatRequests: any[] = [];
  ctx.aiService.chat = async (request: Record<string, any>) => {
    chatRequests.push(request);
    return '重建后优化的正文。';
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(jsonCalls, 0);
  assert.equal(chatRequests.length, 2);
  for (const request of chatRequests) {
    const prompt = (request.messages || []).map((message: any) => String(message.content || '')).join('\n');
    assert.match(prompt, /已还原正文底稿/);
    assert.match(prompt, /我们充分理解本项目的建设目标与实施要求|项目将分三个阶段实施/);
  }
  const finalPlan = getPlan();
  assert.equal(finalPlan.contentGenerationSections['1'].content, '重建后优化的正文。');
  assert.equal(finalPlan.contentGenerationPlans['1'].plan.original_material.optimized, true);
  assert.equal(finalPlan.contentGenerationPlans['1'].plan.original_material.restored_at, '2026-12-30T00:00:00.000Z');
  assert.ok(updates.some((item) => (item.logs || []).some((line: string) => line.includes('2 个小节可直接重建原文'))));
});

test('runContentFrameworkV2：全部小节已有有效还原底稿时跳过还原阶段并只做优化扩写', async () => {
  const originalPlanMarkdown = [
    '# 项目理解',
    '我们充分理解本项目的建设目标与实施要求。',
    '',
    '# 实施计划',
    '项目将分三个阶段实施，确保进度与质量受控。',
  ].join('\n');
  const { ctx, getPlan, updates } = buildV2Context({ workflowKind: 'existing-plan-expansion', originalPlanMarkdown });
  const plan = getPlan();
  plan.originalPlanFile = { fileName: '原方案.docx', contentHash: 'hash-original' };
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
    { id: '2', title: '实施计划', description: '实施计划', contentMode: 'ai-generate' },
  ];
  plan.contentGenerationPlans = {
    '1': buildStoredRestoredPlan(['P001']),
    '2': buildStoredRestoredPlan(['P002']),
  };
  plan.contentGenerationSections = {
    '1': { id: '1', title: '项目理解', status: 'success', content: '已还原的项目理解底稿。', updated_at: '2026-12-30T00:00:00.000Z' },
    '2': { id: '2', title: '实施计划', status: 'success', content: '已还原的实施计划底稿。', updated_at: '2026-12-30T00:00:00.000Z' },
  };
  let jsonCalls = 0;
  ctx.aiService.collectJsonResponse = async () => {
    jsonCalls += 1;
    return {};
  };
  const chatRequests: any[] = [];
  ctx.aiService.chat = async (request: Record<string, any>) => {
    chatRequests.push(request);
    return '基于已有底稿优化的正文。';
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(jsonCalls, 0);
  assert.equal(chatRequests.length, 2);
  for (const request of chatRequests) {
    const prompt = (request.messages || []).map((message: any) => String(message.content || '')).join('\n');
    assert.match(prompt, /已还原正文底稿/);
    assert.match(prompt, /已还原的项目理解底稿|已还原的实施计划底稿/);
  }
  const allLogs = updates.flatMap((item: any) => Array.isArray(item.logs) ? item.logs : []);
  assert.ok(!allLogs.some((line: string) => String(line).includes('开始原方案还原')));
  assert.ok(!allLogs.some((line: string) => String(line).includes('原方案还原完成')));
  const finalPlan = getPlan();
  assert.equal(finalPlan.contentGenerationSections['1'].content, '基于已有底稿优化的正文。');
  assert.equal(finalPlan.contentGenerationPlans['1'].plan.original_material.optimized, true);
  assert.equal(finalPlan.contentGenerationPlans['2'].plan.original_material.optimized, true);
});

test('runContentFrameworkV2：表格需求变化重编排时保留已还原底稿信息', async () => {
  const originalPlanMarkdown = [
    '# 项目理解',
    '我们充分理解本项目的建设目标与实施要求。',
    '',
    '# 实施计划',
    '项目将分三个阶段实施，确保进度与质量受控。',
  ].join('\n');
  const { ctx, getPlan } = buildV2Context({ workflowKind: 'existing-plan-expansion', originalPlanMarkdown });
  const plan = getPlan();
  plan.originalPlanFile = { fileName: '原方案.docx', contentHash: 'hash-original' };
  plan.outlineData.outline = [
    { id: '1', title: '项目理解', description: '理解项目', contentMode: 'ai-generate' },
    { id: '2', title: '实施计划', description: '实施计划', contentMode: 'ai-generate' },
  ];
  plan.contentGenerationPlans = {
    '1': buildStoredRestoredPlan(['P001']),
    '2': buildStoredRestoredPlan(['P002']),
  };
  plan.contentGenerationSections = {
    '1': { id: '1', title: '项目理解', status: 'success', content: '已还原的项目理解底稿。', updated_at: '2026-12-30T00:00:00.000Z' },
    '2': { id: '2', title: '实施计划', status: 'success', content: '已还原的实施计划底稿。', updated_at: '2026-12-30T00:00:00.000Z' },
  };
  ctx.payload.generationOptions.tableRequirement = 'light';
  let planningCalls = 0;
  ctx.aiService.collectJsonResponse = async () => {
    planningCalls += 1;
    return {
      writing_focus: '按新的表格需求重新编排',
      knowledge: { item_ids: [] },
      facts: { titles: [] },
      table: { needed: false, purpose: '' },
    };
  };
  const chatRequests: any[] = [];
  ctx.aiService.chat = async (request: Record<string, any>) => {
    chatRequests.push(request);
    return '保留底稿并优化后的正文。';
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(planningCalls, 2);
  assert.equal(chatRequests.length, 2);
  for (const request of chatRequests) {
    const prompt = (request.messages || []).map((message: any) => String(message.content || '')).join('\n');
    assert.match(prompt, /已还原正文底稿/);
    assert.match(String(request.logTitle || ''), /原方案优化扩写/);
  }
  const finalPlan = getPlan();
  assert.equal(finalPlan.contentGenerationSections['1'].content, '保留底稿并优化后的正文。');
  assert.equal(finalPlan.contentGenerationPlans['1'].table_requirement, 'light');
  assert.equal(finalPlan.contentGenerationPlans['1'].plan.original_material.restored, true);
  assert.equal(finalPlan.contentGenerationPlans['1'].plan.original_material.optimized, true);
  assert.deepEqual(finalPlan.contentGenerationPlans['1'].plan.original_material.source_ids, ['P001']);
  assert.equal(finalPlan.contentGenerationPlans['2'].plan.original_material.optimized, true);
});

test('runContentFrameworkV2：light 表格需求不回退，按全文上限全局择优并清除落选表格计划', async () => {
  const { ctx, getPlan, updates } = buildV2Context();
  ctx.payload.generationOptions.tableRequirement = 'light';
  const plan = getPlan();
  plan.outlineData.outline = Array.from({ length: 5 }, (_, index) => ({
    id: String(index + 1),
    title: `章节${index + 1}`,
    description: '章节说明',
    contentMode: 'ai-generate',
  }));
  const planningRequests: any[] = [];
  ctx.aiService.collectJsonResponse = async (request: Record<string, any>) => {
    planningRequests.push(request);
    return {
      writing_focus: '聚焦本章节',
      knowledge: { item_ids: [] },
      facts: { titles: [] },
      table: { needed: true, purpose: '展示内容' },
    };
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(planningRequests.length, 5);
  for (const request of planningRequests) {
    const prompt = (request.messages || []).map((message: any) => String(message.content || '')).join('\n');
    assert.match(prompt, /全文表格上限为 1 个/);
    assert.match(prompt, /共 5 个叶子小节/);
  }
  const storedPlans = getPlan().contentGenerationPlans || {};
  const neededIds = Object.entries(storedPlans)
    .filter(([, stored]: any) => stored?.plan?.table?.needed)
    .map(([id]) => id);
  assert.deepEqual(neededIds, ['3']);
  assert.ok(Object.values(storedPlans).every((stored: any) => stored?.table_requirement === 'light'));
  const last = updates.at(-1) as any;
  assert.ok((last.logs || []).some((line: string) => line.includes('表格需求：少量') && line.includes('全文最多 1 个表格') && line.includes('本轮最多新增 1 个')));
  assert.ok((last.logs || []).some((line: string) => line.includes('整体编排完成：表格候选 5 个，入选 1 个')));
});

test('runContentFrameworkV2：已完成小节的保留表格计入上限，本轮新增名额为 0', async () => {
  const { ctx, getPlan, updates } = buildV2Context();
  ctx.payload.generationOptions.tableRequirement = 'light';
  const plan = getPlan();
  plan.outlineData.outline = Array.from({ length: 5 }, (_, index) => ({
    id: String(index + 1),
    title: `章节${index + 1}`,
    description: '章节说明',
    contentMode: 'ai-generate',
  }));
  plan.contentGenerationPlans = {
    '1': {
      plan_version: 4,
      table_requirement: 'light',
      updated_at: '',
      plan: {
        writing_focus: '已有章节重点',
        knowledge: { item_ids: [] },
        facts: { titles: [] },
        table: { needed: true, purpose: '已有表格' },
      },
    },
  };
  plan.contentGenerationSections = {
    '1': { id: '1', title: '章节1', status: 'success', content: '已有正文。', updated_at: '' },
  };
  let planningCalls = 0;
  ctx.aiService.collectJsonResponse = async () => {
    planningCalls += 1;
    return {
      writing_focus: '聚焦新增章节',
      knowledge: { item_ids: [] },
      facts: { titles: [] },
      table: { needed: true, purpose: '新增表格' },
    };
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(planningCalls, 4);
  const storedPlans = getPlan().contentGenerationPlans || {};
  const neededIds = Object.entries(storedPlans)
    .filter(([, stored]: any) => stored?.plan?.table?.needed)
    .map(([id]) => id);
  assert.deepEqual(neededIds, ['1']);
  assert.equal((storedPlans as any)['2'].plan.table.needed, false);
  const last = updates.at(-1) as any;
  assert.ok((last.logs || []).some((line: string) => line.includes('表格需求：少量') && line.includes('已有 1 个') && line.includes('本轮最多新增 0 个')));
  assert.ok((last.logs || []).some((line: string) => line.includes('整体编排完成：表格候选 4 个，入选 0 个')));
});

test('runContentFrameworkV2：moderate 表格需求按 40% 上限全局择优', async () => {
  const { ctx, getPlan, updates } = buildV2Context();
  ctx.payload.generationOptions.tableRequirement = 'moderate';
  const plan = getPlan();
  plan.outlineData.outline = Array.from({ length: 5 }, (_, index) => ({
    id: String(index + 1),
    title: `章节${index + 1}`,
    description: '章节说明',
    contentMode: 'ai-generate',
  }));
  const planningRequests: any[] = [];
  ctx.aiService.collectJsonResponse = async (request: Record<string, any>) => {
    planningRequests.push(request);
    return {
      writing_focus: '聚焦本章节',
      knowledge: { item_ids: [] },
      facts: { titles: [] },
      table: { needed: true, purpose: '展示内容' },
    };
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(planningRequests.length, 5);
  for (const request of planningRequests) {
    const prompt = (request.messages || []).map((message: any) => String(message.content || '')).join('\n');
    assert.match(prompt, /全文表格上限为 2 个/);
  }
  const storedPlans = getPlan().contentGenerationPlans || {};
  const neededIds = Object.entries(storedPlans)
    .filter(([, stored]: any) => stored?.plan?.table?.needed)
    .map(([id]) => id);
  assert.deepEqual(neededIds, ['2', '4']);
  const last = updates.at(-1) as any;
  assert.ok((last.logs || []).some((line: string) => line.includes('表格需求：适中') && line.includes('全文最多 2 个表格') && line.includes('本轮最多新增 2 个')));
  assert.ok((last.logs || []).some((line: string) => line.includes('整体编排完成：表格候选 5 个，入选 2 个')));
});

test('runContentFrameworkV2：历史编排的表格需求不匹配时不复用，按当前需求重新编排', async () => {
  const { ctx, getPlan } = buildV2Context();
  ctx.payload.generationOptions.tableRequirement = 'light';
  const plan = getPlan();
  plan.outlineData.outline = Array.from({ length: 5 }, (_, index) => ({
    id: String(index + 1),
    title: `章节${index + 1}`,
    description: '章节说明',
    contentMode: 'ai-generate',
  }));
  plan.contentGenerationPlans = {
    '1': {
      plan_version: 4,
      table_requirement: 'heavy',
      updated_at: '',
      plan: {
        writing_focus: '旧编排重点',
        knowledge: { item_ids: [] },
        facts: { titles: [] },
        table: { needed: true, purpose: '旧表格' },
      },
    },
  };
  let planningCalls = 0;
  ctx.aiService.collectJsonResponse = async () => {
    planningCalls += 1;
    return {
      writing_focus: '新编排重点',
      knowledge: { item_ids: [] },
      facts: { titles: [] },
      table: { needed: false, purpose: '' },
    };
  };
  let legacyCalled = 0;
  await runContentFrameworkV2(ctx, async () => { legacyCalled += 1; });
  assert.equal(legacyCalled, 0);
  assert.equal(planningCalls, 5);
  const stored = (getPlan().contentGenerationPlans as any)['1'];
  assert.equal(stored.table_requirement, 'light');
  assert.equal(stored.plan.writing_focus, '新编排重点');
  assert.equal(stored.plan.table.needed, false);
});

test('runContentFrameworkV2：layoutCheck 开启时试导出并执行留白检测，结果写入 stats/logs', async () => {
  const { ctx, updates } = buildV2Context();
  ctx.payload.generationOptions.layoutCheck = true;
  let detectorCalls = 0;
  ctx.layoutGapDetector = async () => {
    detectorCalls += 1;
    return [{
      page: 2,
      column: 1,
      gap_cm: 5.2,
      suggested_words: 180,
      preceding_text: '上一段正文',
      next_text: '下一段正文',
    }];
  };
  await runContentFrameworkV2(ctx, async () => { throw new Error('不应回退 legacy'); });
  assert.equal(detectorCalls, 1);
  const withGap = updates.at(-1);
  assert.ok(withGap);
  assert.deepEqual(withGap?.stats?.content?.layout_gap_check, {
    checked: true,
    gap_count: 1,
    gaps: [{ page: 2, column: 1, gap_cm: 5.2, suggested_words: 180, preceding_text: '上一段正文', next_text: '下一段正文' }],
  });
  assert.ok((withGap?.logs || []).some((line: string) => line.includes('留白检测完成') && line.includes('第 2 页')));
});

test('runContentFrameworkV2：试导出按配置版式把双栏设置传给留白检测', async () => {
  const { ctx } = buildV2Context();
  ctx.payload.generationOptions.layoutCheck = true;
  ctx.config = { export_format: { page: { orientation: 'landscape', two_column: true } } };
  let seen: { twoColumn?: boolean } | undefined;
  ctx.layoutGapDetector = async (_bytes: Buffer, options?: { twoColumn?: boolean }) => {
    seen = options;
    return [];
  };
  await runContentFrameworkV2(ctx, async () => { throw new Error('不应回退 legacy'); });
  assert.equal(seen?.twoColumn, true);
});

test('runContentFrameworkV2：留白检测失败不阻断正文生成', async () => {
  const { ctx, updates } = buildV2Context();
  ctx.payload.generationOptions.layoutCheck = true;
  ctx.layoutGapDetector = async () => { throw new Error('Chromium 不可用'); };
  await runContentFrameworkV2(ctx, async () => { throw new Error('不应回退 legacy'); });
  const withFailure = updates.at(-1);
  assert.deepEqual(withFailure?.stats?.content?.layout_gap_check, { checked: false, error: 'Chromium 不可用' });
  assert.ok((withFailure?.logs || []).some((line: string) => line.includes('留白检测跳过')));
  assert.equal(updates.at(-1)?.status, 'success');
});

test('runContentFrameworkV2：开启留白检测时自动补写图片前过渡段并重新导出复查', async () => {
  const previousDataDir = process.env.YIBIAO_DATA_DIR;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-layout-supplement-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const { ctx, getPlan, updates } = buildV2Context();
    const plan = getPlan();
    const imageContent = '前文段落。\n\n![系统架构图](yibiao-asset://generated-images/demo.png)\n\n图：系统架构图';
    plan.outlineData.outline[0].content = imageContent;
    plan.contentGenerationSections = {
      '1': { id: '1', title: '项目理解', status: 'success', content: imageContent, updated_at: '' },
      '2': { id: '2', title: '实施计划', status: 'success', content: '已有正文。', updated_at: '' },
      '3': { id: '3', title: '规则和页码', status: 'success', content: '已有表格。', updated_at: '' },
    };
    const imageDir = path.join(dataDir, '7', 'workspace', 'generated-images');
    fs.mkdirSync(imageDir, { recursive: true });
    fs.writeFileSync(path.join(imageDir, 'demo.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWUlEQVR4nO3PUQkAIBTAwFfESuY3jiH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBTgaetaxwK1gAAAAASUVORK5CYII=',
      'base64',
    ));
    ctx.payload.generationOptions.layoutCheck = true;
    let detectorCalls = 0;
    ctx.layoutGapDetector = async (_bytes: Buffer, options?: { layoutSources?: any[] }) => {
      detectorCalls += 1;
      if (detectorCalls === 1) {
        assert.equal(options?.layoutSources?.length, 1);
        assert.equal(options?.layoutSources?.[0]?.section_id, '1');
        assert.equal(options?.layoutSources?.[0]?.image_src, 'yibiao-asset://generated-images/demo.png');
        return [{
          page: 2,
          column: 1,
          gap_cm: 5.2,
          suggested_words: 10,
          preceding_text: '前文段落。',
          next_text: '',
          paragraph_id: 'img-p',
          section_id: '1',
          image_src: 'yibiao-asset://generated-images/demo.png',
          image_alt: '系统架构图',
          image_ordinal: 1,
        }];
      }
      return [];
    };

    await runContentFrameworkV2(ctx, async () => { throw new Error('不应回退 legacy'); });

    assert.equal(detectorCalls, 2);
    const finalPlan = getPlan();
    const finalContent = String(finalPlan.contentGenerationSections['1'].content);
    assert.match(finalContent, /前文段落。\n\n本章正文内容。\n\n!\[系统架构图\]/);
    assert.equal(finalPlan.contentGenerationRuntime, undefined);
    const last = updates.at(-1) as any;
    assert.equal(last.status, 'success');
    assert.deepEqual(last.stats?.content?.layout_supplement, {
      attempted: 1,
      inserted: 1,
      failed: 0,
      skipped: 0,
      rechecked: true,
      remaining_gap_count: 0,
    });
    assert.equal(last.stats?.content?.layout_gap_check?.gap_count, 0);
    assert.ok((last.logs || []).some((line: string) => line.includes('留白补写完成')));
    assert.ok((last.logs || []).some((line: string) => line.includes('留白复查完成')));
  } finally {
    if (previousDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('runContentFrameworkV2：恢复时跳过已补写的图片留白，避免重复插入', async () => {
  const { ctx, getPlan, updates } = buildV2Context();
  const plan = getPlan();
  const imageContent = '前文段落。\n\n![系统架构图](yibiao-asset://generated-images/demo.png)\n\n图：系统架构图';
  plan.contentGenerationRuntime = {
    frameworkVersion: 'v2',
    layout_supplemented_figures: ['1:yibiao-asset://generated-images/demo.png:1'],
  };
  plan.contentGenerationSections = {
    '1': { id: '1', title: '项目理解', status: 'success', content: imageContent, updated_at: '' },
    '2': { id: '2', title: '实施计划', status: 'success', content: '已有正文。', updated_at: '' },
    '3': { id: '3', title: '规则和页码', status: 'success', content: '已有表格。', updated_at: '' },
  };
  ctx.payload.resume = true;
  ctx.payload.generationOptions.layoutCheck = true;
  let detectorCalls = 0;
  let supplementCalls = 0;
  const originalChat = ctx.aiService.chat;
  ctx.aiService.chat = async (request: Record<string, unknown>) => {
    if (String(request.logTitle || '').startsWith('格式补写-')) supplementCalls += 1;
    return originalChat(request);
  };
  ctx.layoutGapDetector = async () => {
    detectorCalls += 1;
    return [{
      page: 2,
      column: 1,
      gap_cm: 5.2,
      suggested_words: 10,
      preceding_text: '前文段落。',
      next_text: '',
      paragraph_id: 'img-p',
      section_id: '1',
      image_src: 'yibiao-asset://generated-images/demo.png',
      image_alt: '系统架构图',
      image_ordinal: 1,
    }];
  };

  await runContentFrameworkV2(ctx, async () => { throw new Error('不应回退 legacy'); });

  assert.equal(detectorCalls, 1);
  assert.equal(supplementCalls, 0);
  const finalPlan = getPlan();
  assert.equal(finalPlan.contentGenerationRuntime, undefined);
  assert.equal(finalPlan.contentGenerationSections['1'].content, imageContent);
  const last = updates.at(-1) as any;
  assert.equal(last.status, 'success');
  assert.deepEqual(last.stats?.content?.layout_supplement, {
    attempted: 0,
    inserted: 0,
    failed: 0,
    skipped: 1,
    rechecked: false,
  });
});

test('runContentFrameworkV2：tableRequirement=none 时执行去表格执行器', async () => {
  const { ctx, getPlan, updates } = buildV2Context();
  ctx.payload.generationOptions.tableRequirement = 'none';
  ctx.payload.generationOptions.enableConsistencyAudit = false;
  const originalChat = ctx.aiService.chat;
  ctx.aiService.chat = async (request: Record<string, unknown>) => {
    if (String(request.logTitle || '').startsWith('正文生成-1-')) {
      return '| 项目 | 内容 |\n| --- | --- |\n| 工期 | 180 天 |\n\n以上为正文说明。';
    }
    return originalChat(request);
  };
  ctx.aiService.collectJsonResponse = async (request: Record<string, unknown>) => {
    if (String(request.logTitle || '').startsWith('正文去表格-')) {
      return { replacements: [{ table_id: 'T001', replacement_text: '本项目工期为 180 天。' }] };
    }
    return { writing_focus: '聚焦项目理解', knowledge: { item_ids: [] }, facts: { titles: [] }, table: { needed: false, purpose: '' } };
  };
  await runContentFrameworkV2(ctx, async () => { throw new Error('不应回退 legacy'); });
  const finalPlan = getPlan();
  assert.match(finalPlan.contentGenerationSections['1'].content, /本项目工期为 180 天。/);
  assert.doesNotMatch(finalPlan.contentGenerationSections['1'].content, /\| 项目 \| 内容 \|/);
  assert.equal(finalPlan.contentGenerationRuntime, undefined);
  const last = updates.at(-1) as any;
  assert.deepEqual(last.stats?.content?.table_cleanup, { rewritten: 1, skipped: 0 });
  assert.ok((last.logs || []).some((line: string) => line.includes('正文去表格完成：成功转换 1 个表格')));
});
