import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runGlobalFactsGenerationTask } from '../runners/global-facts-generation';
import type { TaskRunnerContext } from '../types';

async function withTempDataDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'global-facts-v2-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dir;
  try {
    return await run(dir);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function fakePrisma(): unknown {
  return {
    credentialProfile: { findUnique: async () => null },
    credentialImage: { findMany: async () => [] },
    assetItem: { findMany: async () => [] },
    personnelProfile: { findMany: async () => [] },
  };
}

function fakeWorkspaceStore(options: { overview?: string; tenderMarkdown?: string } = {}) {
  let plan: Record<string, unknown> = {
    workflowKind: 'technical-plan',
    projectOverview: options.overview ?? '本项目计划工期 100 日历天，项目位于示例市。',
    tenderFiles: [],
    tenderFile: { fileName: '招标文件.docx' },
    bidAnalysisTasks: {
      projectInfo: { status: 'success', content: '## 项目信息\n项目名称：示例工程' },
    },
    outlineData: {
      outline: [
        { id: '1', title: '项目概述', description: '概述项目背景', children: [] },
      ],
    },
    referenceKnowledgeDocumentIds: [],
  };
  return {
    async loadTechnicalPlan() { return plan; },
    async updateTechnicalPlan(partial: Record<string, unknown>) {
      plan = { ...plan, ...partial };
      return plan;
    },
    async readTenderMarkdown() { return options.tenderMarkdown ?? '# 招标文件\n\n计划工期：100 日历天。\n'; },
    async readOriginalPlanMarkdown() { return ''; },
    async readTenderSourceMarkdown() { return ''; },
  };
}

function createCtx(options: {
  agentService?: unknown;
  aiService?: unknown;
  signal?: AbortSignal;
  workspaceOptions?: { overview?: string; tenderMarkdown?: string };
}): { ctx: TaskRunnerContext; getTask: () => Record<string, any>; updates: Record<string, any>[] } {
  let currentTask: Record<string, any> = {
    task_id: 'task-global-facts-1',
    type: 'global-facts-generation',
    status: 'running',
    progress: 0,
    logs: [],
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    stats: {},
  };
  const updates: Record<string, any>[] = [];
  const workspaceStore = fakeWorkspaceStore(options.workspaceOptions);
  const updateTask = async (partial: Record<string, unknown>) => {
    updates.push(partial);
    currentTask = {
      ...currentTask,
      ...partial,
      logs: partial.logs ?? currentTask.logs,
      stats: partial.stats ?? currentTask.stats,
      updated_at: new Date().toISOString(),
    };
    return currentTask as never;
  };
  const ctx = {
    projectId: 21,
    prisma: fakePrisma(),
    aiService: options.aiService || {
      collectJsonResponse: async () => { throw new Error('不应调用旧 AI 流程'); },
      getConfig: () => ({ context_length_limit: 400000 }),
    },
    agentService: options.agentService,
    workspaceStore,
    knowledgeBaseService: {},
    config: {},
    updateTask,
    payload: {},
    taskControl: {
      queueScopeId: 'global-facts-generation:task-global-facts-1',
      pauseRequested: false,
      isPauseRequested: () => false,
      requestPause: async () => currentTask as never,
      signal: options.signal || new AbortController().signal,
    },
    previousState: {},
  } as unknown as TaskRunnerContext;
  return { ctx, getTask: () => currentTask, updates };
}

function agentSuccess(content: string): unknown {
  return {
    success: true,
    task_id: 'agent-task',
    title: '全局事实变量生成（Agent V2）',
    workspace_dir: '/tmp/agent',
    output_file: 'global-facts.json',
    output_content: content,
    assistant_text: '',
    diff: [],
    session_id: 'session-1',
    retry_count: 0,
    retry_attempts: [],
  };
}

function validFactsContent(): string {
  return JSON.stringify({
    groups: [
      { id: 'duration', title: '工期与进度', content: '- 工期：100 日历天，计划按期开工竣工。' },
      { id: 'quality', title: '质量目标', content: '- 符合国家现行验收标准，一次验收合格。' },
    ],
  });
}

test('全局事实 Agent V2：校验失败后带问题修复，阶段/轮次/检查点与任务状态一致', async () => {
  await withTempDataDir(async (dir) => {
    const calls: Array<{ prompt: string; persistent?: Record<string, unknown>; files?: unknown[] }> = [];
    const agentService = {
      runTask: async (payload: Record<string, any>) => {
        calls.push({ prompt: String(payload.prompt || ''), persistent: payload.persistent_task, files: payload.files });
        if (calls.length === 1) {
          return agentSuccess(JSON.stringify({ groups: [{ id: 'quality', title: '质量目标', content: '- 一次验收合格。' }] }));
        }
        return agentSuccess(validFactsContent());
      },
    };
    const { ctx, getTask } = createCtx({ agentService });
    await runGlobalFactsGenerationTask(ctx);

    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.persistent?.task_key, 'technical-plan-global-facts-p21');
    assert.equal(calls[0]?.persistent?.mode, 'create');
    assert.equal(calls[1]?.persistent?.mode, 'resume');
    assert.match(calls[1]?.prompt || '', /全局事实输出校验失败/);
    assert.match(calls[1]?.prompt || '', /缺少工期、服务期或交付时间相关变量/);
    assert.match(calls[1]?.prompt || '', /上次输出未通过程序校验/);
    assert.ok((calls[0]?.files || []).some((file: any) => file.path === '投标文件目录.md'));
    assert.ok((calls[0]?.files || []).some((file: any) => file.path === '招标解析结果.md'));

    const task = getTask();
    assert.equal(task.status, 'success');
    assert.equal(task.progress, 100);
    assert.equal(task.degraded, undefined);
    assert.equal(task.stats?.agent_v2?.status, 'completed');
    assert.equal(task.stats?.agent_v2?.repair_rounds, 1);
    assert.ok(task.stats?.agent_v2?.stages.some((stage: any) => stage.kind === 'validate' && stage.status === 'error'));
    assert.ok(task.logs.some((line: string) => line.includes('Agent V2：阶段 4/4：修复')));

    const stateFile = path.join(dir, 'agent-v2', 'project-21', 'global-facts-generation.json');
    const saved = JSON.parse(await fs.readFile(stateFile, 'utf8'));
    assert.equal(saved.status, 'completed');
    assert.equal(saved.repair_rounds, 1);
    assert.equal(saved.stages.at(-1).kind, 'complete');
  });
});

test('全局事实 Agent V2：Agent 不可用时回退旧 AI 流程并明确标记降级', async () => {
  await withTempDataDir(async (dir) => {
    const aiCalls: string[] = [];
    const aiService = {
      collectJsonResponse: async (options: Record<string, any>) => {
        aiCalls.push(String(options?.logTitle || options?.progressLabel || ''));
        return {
          groups: [
            { id: 'duration', title: '工期与进度', content: '- 工期：100 日历天，计划按期开工竣工。' },
            { id: 'quality', title: '质量目标', content: '- 符合国家现行验收标准，一次验收合格。' },
          ],
        };
      },
      getConfig: () => ({ context_length_limit: 400000 }),
    };
    const agentService = {
      runTask: async () => ({
        success: false,
        status: 'busy',
        skipped: true,
        message: 'Agent 正在处理其他任务，请耐心等待',
      }),
    };
    const { ctx, getTask } = createCtx({ agentService, aiService });
    await runGlobalFactsGenerationTask(ctx);

    const task = getTask();
    assert.equal(task.status, 'success');
    assert.equal(task.progress, 100);
    assert.equal(task.degraded, true);
    assert.equal(task.stats?.agent_v2?.status, 'completed');
    assert.equal(task.stats?.agent_v2?.degraded, true);
    assert.equal(task.stats?.agent_v2?.fallback_reason, 'agent_unavailable');
    assert.ok(aiCalls.length > 0, '应回退到旧 AI 分段流程');
    assert.ok(task.logs.some((line: string) => line.includes('回退到原有 AI 分段流程')));
    assert.ok(task.logs.some((line: string) => line.includes('已安全降级为原有 AI 流程结果')));
    const stateFile = path.join(dir, 'agent-v2', 'project-21', 'global-facts-generation.json');
    const saved = JSON.parse(await fs.readFile(stateFile, 'utf8'));
    assert.equal(saved.degraded, true);
    assert.equal(saved.fallback_reason, 'agent_unavailable');
  });
});

test('全局事实 Agent V2：Agent 与旧流程都不可用时报出组合后的明确错误', async () => {
  await withTempDataDir(async () => {
    const agentService = {
      runTask: async () => ({
        success: false,
        status: 'busy',
        skipped: true,
        message: 'Agent 正在处理其他任务，请耐心等待',
      }),
    };
    const aiService = {
      collectJsonResponse: async () => { throw new Error('AI 模型未配置'); },
      getConfig: () => ({ context_length_limit: 400000 }),
    };
    const { ctx, getTask } = createCtx({
      agentService,
      aiService,
      workspaceOptions: { overview: '', tenderMarkdown: '招标文件正文（无法识别期限）' },
    });
    await assert.rejects(
      () => runGlobalFactsGenerationTask(ctx),
      (error: unknown) => {
        assert.match((error as Error).message, /旧流程降级同样失败/);
        assert.match((error as Error).message, /全局事实结果缺少 groups/);
        return true;
      },
    );
    assert.equal(getTask().status, 'running');
  });
});

test('全局事实 Agent V2：未接入 Agent 时直接使用旧 AI 流程，不写 Agent V2 检查点', async () => {
  await withTempDataDir(async (dir) => {
    const aiService = {
      collectJsonResponse: async () => ({
        groups: [{ id: 'duration', title: '工期与进度', content: '- 工期：100 日历天，计划按期开工竣工。' }],
      }),
      getConfig: () => ({ context_length_limit: 400000 }),
    };
    const { ctx, getTask } = createCtx({ aiService });
    await runGlobalFactsGenerationTask(ctx);
    assert.equal(getTask().status, 'success');
    assert.equal(getTask().degraded, false);
    const stateFile = path.join(dir, 'agent-v2', 'project-21', 'global-facts-generation.json');
    await assert.rejects(() => fs.access(stateFile));
  });
});
