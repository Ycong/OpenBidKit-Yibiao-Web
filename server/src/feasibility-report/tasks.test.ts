import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  importParsedSources,
  loadFeasibilityState,
  saveAnalysis,
  saveChapterContent,
  saveKeyParameters,
  saveOutline,
  saveOutlineConfig,
  saveProjectInfo,
  updateFeasibilityState,
} from './store';
import {
  startContentTask,
  startOutlineAdjustmentTask,
  startOutlineTask,
  startParametersTask,
  runFeasibilityAnalysisTask,
  type FeasibilityAi,
  type FeasibilityTaskDeps,
} from './tasks';
import { requestPauseFeasibilityContent } from './taskManager';
import { collectLeaves } from './outline';

async function withTempDataDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'feasibility-tasks-'));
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

const PROJECT_ID = 7;

function messagesText(request: Record<string, unknown>): string {
  const messages = Array.isArray(request.messages) ? request.messages : [];
  return messages.map((item) => String((item as { content?: unknown }).content || '')).join('\n');
}

function fakeAi(handlers: { chat?: (request: Record<string, unknown>) => Promise<string>; requestJson?: (request: Record<string, unknown>) => Promise<unknown> }): FeasibilityAi {
  return {
    chat: handlers.chat || (async () => ''),
    requestJson: handlers.requestJson || (async () => ({})),
  };
}

async function seedOutlineProject() {
  await saveProjectInfo(PROJECT_ID, { projectName: '示例产业园项目', industry: '制造业' });
  await saveAnalysis(PROJECT_ID, '## 项目概况\n\n项目位于示例市。');
  await saveOutline(PROJECT_ID, {
    outlineData: {
      outline: [{
        id: '1',
        title: '概述',
        description: '总述',
        children: [
          { id: '1.1', title: '项目概况', description: '概况重点' },
          { id: '1.2', title: '编制依据', description: '依据重点' },
        ],
      }],
      project_name: '示例产业园项目',
      project_overview: '项目位于示例市。',
    },
    reason: 'replace',
  });
}

test('可研任务：资料分析分段提取并合并，结果落盘为九板块 Markdown', async () => {
  await withTempDataDir(async () => {
    await saveProjectInfo(PROJECT_ID, { projectName: '分析项目' });
    await importParsedSources(PROJECT_ID, [{ fileName: '资料.md', markdown: 'A'.repeat(2000) }]);
    let segmentCalls = 0;
    let mergeCalls = 0;
    const deps: FeasibilityTaskDeps = {
      aiConfig: { context_length_limit: 1000 },
      ai: fakeAi({
        requestJson: async (request) => {
          const text = messagesText(request);
          if (text.includes('分段分析结果')) {
            mergeCalls += 1;
            return { project_overview: '合并后的项目概况', missing_information: '缺少可研批复' };
          }
          segmentCalls += 1;
          return { project_overview: '分段概况', background_and_necessity: '建设必要性' };
        },
      }),
    };
    await runFeasibilityAnalysisTask(PROJECT_ID, deps);
    const state = await loadFeasibilityState(PROJECT_ID);
    assert.ok(segmentCalls >= 2, `应拆分多段，实际 ${segmentCalls}`);
    assert.equal(mergeCalls, 1);
    assert.equal(state.analysisTask?.status, 'success');
    assert.equal(state.analysisTask?.progress, 100);
    assert.match(state.analysisMarkdown, /## 项目概况\n\n合并后的项目概况/);
    assert.match(state.analysisMarkdown, /## 缺失资料清单\n\n缺少可研批复/);
    assert.ok(state.analysisTask?.logs.some((log) => log.includes('正在合并分段分析结果')));
    assert.equal(state.outlineData, null);
  });
});

test('可研任务：目录生成规范化层级/编号/知识库引用，成功后清空下游', async () => {
  await withTempDataDir(async () => {
    await saveProjectInfo(PROJECT_ID, { projectName: '目录项目' });
    await saveAnalysis(PROJECT_ID, '## 项目概况\n\n资料');
    await saveOutlineConfig(PROJECT_ID, { referenceDocumentIds: ['doc1'] });
    const knowledgeBaseService = {
      getOutlineReferences: async () => ({
        items: [{ id: 'doc1::allowed', title: '案例一', resume: '简介一' }],
      }),
    };
    const deps: FeasibilityTaskDeps = {
      ai: fakeAi({
        requestJson: async () => ({
          outline: [{
            title: '第一章 概述',
            description: '总述',
            children: [{
              title: '1.1 项目概况',
              description: '本项目位于示例市',
              knowledge_item_ids: ['doc1::allowed'],
              children: [{
                title: '1.1.1 项目名称',
                description: '名称',
                knowledge_item_ids: ['doc1::allowed', 'doc1::bogus'],
                children: [{ title: '第四级', description: '丢弃' }],
              }],
            }],
          }],
        }),
      }),
      knowledgeBaseService,
    };
    const started = await startOutlineTask(PROJECT_ID, deps);
    assert.equal(started.task.status, 'running');
    await started.done;
    const state = await loadFeasibilityState(PROJECT_ID);
    assert.equal(state.outlineTask?.status, 'success');
    assert.equal(state.outlineTask?.progress, 100);
    const root = state.outlineData?.outline[0];
    assert.equal(root?.title, '概述');
    assert.equal(root?.id, '1');
    assert.equal(root?.children?.[0].id, '1.1');
    assert.equal(root?.children?.[0].children?.[0].id, '1.1.1');
    assert.equal(root?.children?.[0].children?.[0].children, undefined);
    assert.equal(root?.children?.[0].knowledge_item_ids, undefined);
    assert.deepEqual(root?.children?.[0].children?.[0].knowledge_item_ids, ['doc1::allowed']);
    assert.equal(state.outlineData?.project_name, '目录项目');
    assert.equal(state.keyParametersMarkdown, '');
    assert.ok(state.outlineTask?.logs.some((log) => log.includes('已读取 1 条知识库轻量条目')));
    assert.ok(state.outlineTask?.logs.some((log) => log.includes('已生成 1 个一级目录')));
  });
});

test('可研任务：目录 AI 调整保留无关节点、清空旧正文与下游，并记录调整摘要', async () => {
  await withTempDataDir(async () => {
    await seedOutlineProject();
    await saveChapterContent(PROJECT_ID, { nodeId: '1.1', content: '旧正文' });
    await saveKeyParameters(PROJECT_ID, '旧口径');
    // saveKeyParameters 清空旧正文；重新写入以验证调整会清空正文
    await saveChapterContent(PROJECT_ID, { nodeId: '1.1', content: '旧正文' });
    const deps: FeasibilityTaskDeps = {
      ai: fakeAi({
        requestJson: async (request) => {
          assert.match(messagesText(request), /把项目概况合并到总述/);
          return {
            outline: [{
              title: '概述',
              description: '总述',
              children: [{ title: '项目概况', description: '已合并', knowledge_item_ids: ['doc1::allowed'] }],
            }],
            summary: '已将项目概况保留并压缩说明。',
          };
        },
      }),
      knowledgeBaseService: {
        getOutlineReferences: async () => ({ items: [{ id: 'doc1::allowed', title: '案例', resume: '简介' }] }),
      },
    };
    const started = await startOutlineAdjustmentTask(PROJECT_ID, { requirement: '把项目概况合并到总述' }, deps);
    await started.done;
    const state = await loadFeasibilityState(PROJECT_ID);
    assert.equal(state.outlineAdjustmentTask?.status, 'success');
    assert.equal(state.outlineData?.outline[0].children?.length, 1);
    assert.equal(state.outlineData?.outline[0].children?.[0].content, undefined);
    assert.equal(state.keyParametersMarkdown, '');
    assert.equal(state.parametersTask, undefined);
    assert.equal(state.contentTask, undefined);
    assert.equal(state.humanWritingTask, undefined);
    const stats = state.outlineAdjustmentTask?.stats as { adjustment?: { requirement?: string; summary?: string } };
    assert.equal(stats.adjustment?.requirement, '把项目概况合并到总述');
    assert.equal(stats.adjustment?.summary, '已将项目概况保留并压缩说明。');
  });
});

test('可研任务：关键参数生成落盘并清空旧正文与下游任务', async () => {
  await withTempDataDir(async () => {
    await seedOutlineProject();
    await saveChapterContent(PROJECT_ID, { nodeId: '1.1', content: '旧正文' });
    const deps: FeasibilityTaskDeps = {
      ai: fakeAi({ chat: async (request) => {
        assert.match(messagesText(request), /报告目录/);
        return '## 项目身份信息\n\n- 项目名称：示例产业园项目\n- 总投资：【待补充】';
      } }),
    };
    const started = await startParametersTask(PROJECT_ID, deps);
    await started.done;
    const state = await loadFeasibilityState(PROJECT_ID);
    assert.equal(state.parametersTask?.status, 'success');
    assert.match(state.keyParametersMarkdown, /总投资：【待补充】/);
    assert.ok(!state.outlineData?.outline[0].children?.[0].content);
    assert.equal(state.contentTask, undefined);
    assert.equal(state.humanWritingTask, undefined);
  });
});

test('可研任务：正文生成支持暂停并在完成后恢复，审校保留事实且不重复第一段', async () => {
  await withTempDataDir(async () => {
    await seedOutlineProject();
    await saveKeyParameters(PROJECT_ID, '关键参数：示例产业园项目');
    let generationCalls = 0;
    let reviewCalls = 0;
    let pausedOnce = false;
    const deps: FeasibilityTaskDeps = {
      ai: fakeAi({
        chat: async (request) => {
          const text = messagesText(request);
          if (text.includes('请只审校下面的已有正文')) {
            reviewCalls += 1;
            const marker = '不得补写资料中不存在的事实。\n\n';
            const original = text.slice(text.indexOf(marker) + marker.length).trim();
            return `${original} 审校完成。`;
          }
          generationCalls += 1;
          if (!pausedOnce) {
            pausedOnce = true;
            await requestPauseFeasibilityContent(PROJECT_ID);
          }
          return `生成的第一段正文 ${generationCalls}。`;
        },
      }),
    };
    const started = await startContentTask(PROJECT_ID, {}, deps);
    await started.done;
    let state = await loadFeasibilityState(PROJECT_ID);
    assert.equal(state.contentTask?.status, 'paused');
    assert.equal(state.contentTask?.pause_requested, false);
    assert.equal(generationCalls, 1);
    let leaves = collectLeaves(state.outlineData?.outline || []);
    assert.match(leaves[0].content || '', /生成的第一段正文/);
    assert.ok(!String(leaves[1].content || '').trim());
    assert.equal(reviewCalls, 0);
    assert.match(state.contentTask?.logs.join('\n') || '', /正文生成已暂停/);

    const resumed = await startContentTask(PROJECT_ID, { resume: true, onlyMissing: true }, deps);
    await resumed.done;
    state = await loadFeasibilityState(PROJECT_ID);
    assert.equal(state.contentTask?.status, 'success');
    assert.equal(state.contentTask?.progress, 100);
    leaves = collectLeaves(state.outlineData?.outline || []);
    assert.equal(leaves.length, 2);
    assert.match(leaves[0].content || '', /生成的第一段正文/);
    assert.match(leaves[1].content || '', /生成的第一段正文 2/);
    assert.match(leaves[0].content || '', /审校完成/);
    const stats = state.contentTask?.stats as { phase?: string; reviewedNodeIds?: string[] };
    assert.equal(stats.phase, 'done');
    assert.equal(stats.reviewedNodeIds?.length, 2);
    assert.equal(reviewCalls, 2);
  });
});

test('可研任务：暂停态阻塞其他任务，仅正文续写可启动；AI 失败写入任务错误', async () => {
  await withTempDataDir(async () => {
    await seedOutlineProject();
    await saveKeyParameters(PROJECT_ID, '关键参数');
    await updateFeasibilityState(PROJECT_ID, (state) => {
      state.contentTask = {
        task_id: 'paused-1',
        type: 'feasibility-content',
        status: 'paused',
        progress: 40,
        logs: ['已暂停'],
        started_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        stats: { phase: 'generating', reviewedNodeIds: [] },
      };
    });
    await assert.rejects(() => startOutlineTask(PROJECT_ID, { ai: fakeAi({}) }), /正文生成已暂停/);

    // 清理暂停态后验证 AI 失败
    await updateFeasibilityState(PROJECT_ID, (state) => { state.contentTask = undefined; });
    const started = await startOutlineTask(PROJECT_ID, {
      ai: fakeAi({ requestJson: async () => { throw new Error('上游模型不可用'); } }),
    });
    await started.done;
    const state = await loadFeasibilityState(PROJECT_ID);
    assert.equal(state.outlineTask?.status, 'error');
    assert.match(state.outlineTask?.error || '', /上游模型不可用/);
    assert.equal(state.outlineData, null);
    assert.match(state.outlineTask?.logs.join('\n') || '', /上游模型不可用/);
  });
});

test('可研任务：同一项目同时只允许一个任务，取消后旧任务不再写入', async () => {
  await withTempDataDir(async () => {
    await saveProjectInfo(PROJECT_ID, { projectName: '并发项目' });
    await saveAnalysis(PROJECT_ID, '分析');
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let callStarted: (() => void) | undefined;
    const startedCall = new Promise<void>((resolve) => { callStarted = resolve; });
    const deps: FeasibilityTaskDeps = {
      ai: fakeAi({ requestJson: async () => {
        callStarted?.();
        await gate;
        return { outline: [{ title: '概述', description: '总述' }] };
      } }),
    };
    const started = await startOutlineTask(PROJECT_ID, deps);
    await startedCall;
    await assert.rejects(() => startContentTask(PROJECT_ID, {}, { ai: fakeAi({}) }), /正在执行/);
    const { cancelActiveFeasibilityTask } = await import('./taskManager');
    assert.equal(await cancelActiveFeasibilityTask(PROJECT_ID, '测试取消'), true);
    release?.();
    await started.done;
    const state = await loadFeasibilityState(PROJECT_ID);
    assert.equal(state.outlineTask?.status, 'error');
    assert.match(state.outlineTask?.error || '', /测试取消/);
    assert.equal(state.outlineData, null);
  });
});
