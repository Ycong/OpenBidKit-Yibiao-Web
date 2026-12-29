import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  clearFeasibilityReport,
  importParsedSources,
  loadFeasibilityState,
  readCombinedSourceMarkdown,
  readSourceMarkdown,
  removeSourceDocument,
  saveAnalysis,
  saveChapterContent,
  saveKeyParameters,
  saveOutline,
  saveOutlineConfig,
  saveProjectInfo,
  updateFeasibilityState,
  updateStep,
} from './store';

async function withTempDataDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'feasibility-store-'));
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

const PROJECT_ID = 42;

test('可研存储：默认状态、项目信息校验与步骤保存', async () => {
  await withTempDataDir(async () => {
    const initial = await loadFeasibilityState(PROJECT_ID);
    assert.equal(initial.step, 'materials');
    assert.equal(initial.outlineTemplate, 'government');
    assert.equal(initial.targetWords, 30000);
    assert.equal(initial.outlineData, null);
    assert.equal(initial.projectInfo.projectName, '');

    await assert.rejects(() => saveProjectInfo(PROJECT_ID, { projectName: '   ' }), /请填写项目名称/);
    const saved = await saveProjectInfo(PROJECT_ID, { projectName: ' 示例项目 ', projectType: 'enterprise', industry: ' 制造 ' });
    assert.equal(saved.projectInfo.projectName, '示例项目');
    assert.equal(saved.projectInfo.projectType, 'enterprise');
    assert.equal(saved.projectInfo.constructionPeriodYears, '2');
    assert.equal(saved.projectInfo.operationPeriodYears, '20');
    const stepped = await updateStep(PROJECT_ID, 'outline');
    assert.equal(stepped.step, 'outline');
    const normalizedStep = await updateStep(PROJECT_ID, 'bogus');
    assert.equal(normalizedStep.step, 'materials');
  });
});

test('可研存储：资料导入、读取、移除与下游清空', async () => {
  await withTempDataDir(async () => {
    await saveProjectInfo(PROJECT_ID, { projectName: '资料测试' });
    await saveAnalysis(PROJECT_ID, '分析结果');
    const state = await importParsedSources(PROJECT_ID, [
      { fileName: 'a.md', markdown: '# A\n内容一', parserLabel: '本地解析' },
      { fileName: 'b.pdf', markdown: '# B\n内容二' },
    ]);
    assert.equal(state.sourceFiles.length, 2);
    assert.equal(state.sourceFiles[0].markdownChars, '# A\n内容一'.length);
    assert.match(state.sourceFiles[0].markdownPath, /^feasibility-report\/sources\/.+\.md$/);
    assert.equal(state.analysisMarkdown, '');
    assert.equal(state.outlineData, null);
    assert.ok(!('analysisTask' in state));

    const first = state.sourceFiles[0];
    assert.match(await readSourceMarkdown(PROJECT_ID, first.id), /# A/);
    const combined = await readCombinedSourceMarkdown(PROJECT_ID);
    assert.match(combined, /## a\.md/);
    assert.match(combined, /## b\.pdf/);

    const removed = await removeSourceDocument(PROJECT_ID, first.id);
    assert.equal(removed.success, true);
    assert.equal(removed.state.sourceFiles.length, 1);
    assert.match(removed.state.sourceFiles[0].fileName, /b\.pdf/);

    const missing = await removeSourceDocument(PROJECT_ID, 'not-exist');
    assert.equal(missing.success, false);
    assert.equal(missing.message, '未找到要移除的资料');
  });
});

test('可研存储：目录保存的 sort/edit/replace 语义与正文清理', async () => {
  await withTempDataDir(async () => {
    await saveProjectInfo(PROJECT_ID, { projectName: '目录测试' });
    await saveAnalysis(PROJECT_ID, '分析结果');
    await saveOutlineConfig(PROJECT_ID, { outlineTemplate: 'hi_tech', targetWords: 1200, referenceDocumentIds: ['doc1', 'doc1', ' doc2 '] });
    const afterConfig = await loadFeasibilityState(PROJECT_ID);
    assert.equal(afterConfig.outlineTemplate, 'hi_tech');
    assert.equal(afterConfig.targetWords, 1200);
    assert.deepEqual(afterConfig.referenceDocumentIds, ['doc1', 'doc2']);

    const outlineData = {
      outline: [{
        id: '1',
        title: '第一章 概述',
        description: '总述',
        children: [
          { id: '1.1', title: '项目概况', description: '概况' },
          { id: '1.2', title: '编制依据', description: '依据' },
        ],
      }],
      project_name: '目录测试',
    };
    let state = await saveOutline(PROJECT_ID, { outlineData, reason: 'replace' });
    assert.equal(state.outlineData?.outline[0].title, '第一章 概述');
    assert.equal(state.outlineData?.outline[0].id, '1');

    state = await saveChapterContent(PROJECT_ID, { nodeId: '1.1', content: '第一节正文' });
    state = await saveChapterContent(PROJECT_ID, { nodeId: '1.2', content: '第二节正文' });
    state = await saveKeyParameters(PROJECT_ID, '关键参数口径');
    // saveKeyParameters 会清空旧正文（桌面语义）
    assert.ok(!state.outlineData?.outline[0].children?.[0].content);
    state = await saveChapterContent(PROJECT_ID, { nodeId: '1.1', content: '第一节正文' });
    state = await saveChapterContent(PROJECT_ID, { nodeId: '1.2', content: '第二节正文' });

    // sort：只排序不改正文，也不清关键参数
    state = await saveOutline(PROJECT_ID, { outlineData: state.outlineData, reason: 'sort' });
    assert.equal(state.keyParametersMarkdown, '关键参数口径');
    assert.equal(state.outlineData?.outline[0].children?.[0].content, '第一节正文');
    assert.equal(state.outlineData?.outline[0].children?.[1].content, '第二节正文');

    // edit：只清受影响节点正文，未受影响节点从快照恢复，关键参数清空
    const edited = {
      ...state.outlineData!,
      outline: [{
        ...state.outlineData!.outline[0],
        title: '项目概述',
        children: [
          { ...state.outlineData!.outline[0].children![0], title: '项目概况（修订）', content: '第一节正文' },
          { ...state.outlineData!.outline[0].children![1], content: '第二节正文' },
        ],
      }],
    };
    state = await saveOutline(PROJECT_ID, { outlineData: edited, reason: 'edit', affectedNodeIds: ['1.1'] });
    assert.equal(state.outlineData?.outline[0].title, '项目概述');
    assert.ok(!state.outlineData?.outline[0].children?.[0].content);
    assert.equal(state.outlineData?.outline[0].children?.[1].content, '第二节正文');
    assert.equal(state.keyParametersMarkdown, '');

    // replace：全部正文清空
    state = await saveChapterContent(PROJECT_ID, { nodeId: '1.2', content: '再次写入' });
    state = await saveOutline(PROJECT_ID, { outlineData: state.outlineData, reason: 'replace' });
    assert.ok(!state.outlineData?.outline[0].children?.[1].content);
    await assert.rejects(() => saveChapterContent(PROJECT_ID, { nodeId: 'missing', content: 'x' }), /未找到要保存的章节/);
    await assert.rejects(() => saveChapterContent(PROJECT_ID, { nodeId: '', content: 'x' }), /缺少章节编号/);
  });
});

test('可研存储：正文任务运行/暂停时锁定目录与手工正文，重置后解除', async () => {
  await withTempDataDir(async () => {
    await saveProjectInfo(PROJECT_ID, { projectName: '锁测试' });
    await saveAnalysis(PROJECT_ID, '分析');
    let state = await saveOutline(PROJECT_ID, {
      outlineData: { outline: [{ id: '1', title: '概述', description: '', children: [{ id: '1.1', title: '概况', description: '' }] }] },
      reason: 'replace',
    });
    assert.equal(state.outlineData?.outline[0].children?.[0].id, '1.1');

    await updateFeasibilityState(PROJECT_ID, (next) => {
      next.contentTask = {
        task_id: 't-1',
        type: 'feasibility-content',
        status: 'paused',
        progress: 30,
        logs: ['已暂停'],
        started_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    });
    await assert.rejects(() => saveChapterContent(PROJECT_ID, { nodeId: '1.1', content: 'x' }), /正文生成或审校任务正在运行或已暂停/);
    await assert.rejects(() => saveOutline(PROJECT_ID, { outlineData: state.outlineData, reason: 'sort' }), /正文生成或审校任务正在运行或已暂停/);

    const cleared = await clearFeasibilityReport(PROJECT_ID);
    assert.equal(cleared.step, 'materials');
    assert.equal(cleared.outlineData, null);
    assert.equal(cleared.keyParametersMarkdown, '');
    assert.equal('contentTask' in cleared, false);
    await assert.rejects(() => saveChapterContent(PROJECT_ID, { nodeId: '1.1', content: 'x' }), /未找到要保存的章节/);
    const recreated = await saveOutline(PROJECT_ID, {
      outlineData: { outline: [{ id: '1', title: '新目录', description: '', children: [{ id: '1.1', title: '概况', description: '' }] }] },
      reason: 'replace',
    });
    assert.equal(recreated.outlineData?.outline[0].children?.[0].id, '1.1');
    const updated = await saveChapterContent(PROJECT_ID, { nodeId: '1.1', content: '恢复后可编辑' });
    assert.equal(updated.outlineData?.outline[0].children?.[0].content, '恢复后可编辑');
  });
});

test('可研存储：服务重启后遗留任务归一化（正文 paused、其他 error）', async () => {
  await withTempDataDir(async () => {
    await updateFeasibilityState(PROJECT_ID, (state) => {
      state.projectInfo.projectName = '重启测试';
      state.contentTask = {
        task_id: 'content-1',
        type: 'feasibility-content',
        status: 'running',
        progress: 44,
        logs: ['正在撰写：项目概况'],
        started_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        stats: { phase: 'generating', reviewedNodeIds: [] },
      };
      state.outlineTask = {
        task_id: 'outline-1',
        type: 'feasibility-outline',
        status: 'pausing',
        progress: 20,
        logs: ['生成中'],
        started_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      };
    });
    const loaded = await loadFeasibilityState(PROJECT_ID);
    assert.equal(loaded.contentTask?.status, 'paused');
    assert.equal(loaded.contentTask?.pause_requested, false);
    assert.deepEqual(loaded.contentTask?.stats, { phase: 'generating', reviewedNodeIds: [] });
    const contentLogs = loaded.contentTask?.logs || [];
    assert.match(contentLogs[contentLogs.length - 1] || '', /服务重启或中断后已暂停/);
    assert.equal(loaded.outlineTask?.status, 'error');
    assert.match(loaded.outlineTask?.error || '', /服务重启或中断后已终止/);
    // 再次读取不应重复追加日志
    const loadedAgain = await loadFeasibilityState(PROJECT_ID);
    assert.equal(loadedAgain.contentTask?.logs.length, loaded.contentTask?.logs.length);
    assert.equal(loadedAgain.outlineTask?.logs.length, loaded.outlineTask?.logs.length);
  });
});
