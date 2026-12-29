import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ADJUSTMENT_OUTLINE_FILE,
  ADJUSTMENT_RESULT_FILE,
  buildAdjustmentContext,
  buildAdjustmentFiles,
  buildAdjustmentPrompt,
  buildSectionRequirement,
  adjustmentContentFile,
  readAdjustmentWorkspace,
  syncAdjustmentToPlan,
} from './documentAdjustment';

function makePlan() {
  return {
    workflowKind: 'technical-plan',
    outlineData: {
      project_name: '测试项目',
      outline: [
        {
          id: '1',
          title: '第一章 概述',
          description: '项目概述',
          contentMode: 'ai-generate',
          children: [
            { id: '1.1', title: '项目理解', description: '理解', contentMode: 'ai-generate', content: '旧正文一' },
            { id: '1.2', title: '编制依据', description: '依据', contentMode: 'ai-generate', content: '旧正文二' },
          ],
        },
        { id: '2', title: '第二章 方案', contentMode: 'ai-generate', children: [
          { id: '2.1', title: '技术路线', description: '路线', contentMode: 'ai-generate', content: '' },
        ] },
      ],
    },
    contentGenerationSections: {
      '1.1': { id: '1.1', title: '项目理解', status: 'success', content: '旧正文一' },
      '1.2': { id: '1.2', title: '编制依据', status: 'success', content: '旧正文二' },
      '2.1': { id: '2.1', title: '技术路线', status: 'idle', content: '' },
    },
    contentGenerationRuntime: { section_words: { '1.1': 4 }, phase: 'generating' },
    contentGenerationTask: {
      task_id: 't1', status: 'success', progress: 100, logs: [],
      stats: { content: { current_words: 8, preview_ready_section_ids: ['1.1', '1.2'] } },
    },
    globalFacts: [{ id: 'g', title: '工期', content: '180 天' }],
    projectOverview: '项目概述文本',
    techRequirements: '技术要求文本',
    bidAnalysisTasks: {},
  } as any;
}

function writeWorkspace(files: Array<{ path: string; content: string }>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adjust-'));
  for (const file of files) {
    const target = path.join(dir, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content, 'utf8');
  }
  return dir;
}

test('buildAdjustmentContext 收集叶子与文件，提示词包含任务要求与当前小节数', () => {
  const plan = makePlan();
  const context = buildAdjustmentContext(plan);
  assert.equal(context.leaves.length, 3);
  assert.equal(context.leaves[0].file, adjustmentContentFile('1.1'));
  const files = buildAdjustmentFiles(context, { tenderMarkdown: '招标正文' });
  const outlineFile = files.find((file) => file.path === ADJUSTMENT_OUTLINE_FILE);
  assert.ok(outlineFile);
  const outline = JSON.parse(outlineFile!.content);
  assert.equal(outline.project_name, '测试项目');
  assert.deepEqual(outline.outline[0].children.map((node: any) => node.id), ['1.1', '1.2']);
  assert.ok(!('content' in outline.outline[0].children[0]));
  assert.ok(files.find((file) => file.path === '正文/1.1.md')?.content === '旧正文一');
  assert.ok(files.find((file) => file.path === '参考/项目资料.md')?.content.includes('招标正文'));
  const prompt = buildAdjustmentPrompt(context, { kind: 'adjust', requirement: '调整第 1.1 节' });
  assert.match(prompt, /调整第 1.1 节/);
  assert.match(prompt, /3 个叶子小节/);
  const requirement = buildSectionRequirement(context, ['1.1'], '');
  assert.match(requirement, /涉及小节/);
  assert.match(requirement, /1\.1 项目理解/);
  assert.match(requirement, /尚无正文/);
  assert.throws(() => buildSectionRequirement(context, ['missing'], 'x'), /不存在/);
});

test('readAdjustmentWorkspace 读取修改并校验：改写/新增/删除/缺文件/未引用文件', () => {
  const plan = makePlan();
  const context = buildAdjustmentContext(plan);
  const files = buildAdjustmentFiles(context);
  files.push({ path: '正文/2.2.md', content: '新增小节正文' });
  const dir = writeWorkspace(files);
  // 修改目录：1.1 改名，删除 1.2，2 章新增 2.2（带 id），并补正文文件
  const outline = JSON.parse(fs.readFileSync(path.join(dir, ADJUSTMENT_OUTLINE_FILE), 'utf8'));
  outline.outline[0].children[0].title = '项目理解（修订）';
  outline.outline[0].children = outline.outline[0].children.filter((node: any) => node.id !== '1.2');
  outline.outline[1].children.push({ id: '2.2', title: '质量保证', description: '质保', content_mode: 'ai-generate' });
  fs.writeFileSync(path.join(dir, ADJUSTMENT_OUTLINE_FILE), JSON.stringify(outline), 'utf8');
  fs.writeFileSync(path.join(dir, '正文/1.1.md'), '新正文一', 'utf8');
  fs.writeFileSync(path.join(dir, '正文/2.2.md'), '质量保证正文', 'utf8');

  const parsed = readAdjustmentWorkspace(dir, context);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.changedOutline, true);
  assert.deepEqual(parsed.removedNodeIds, ['1.2']);
  assert.equal(parsed.contents['1.1'], '新正文一');
  assert.equal(parsed.contents['2.2'], '质量保证正文');
  assert.ok(parsed.changedContentIds.includes('1.1'));
  assert.ok(!parsed.changedContentIds.includes('2.1'));

  const sync = syncAdjustmentToPlan(plan, parsed);
  assert.equal(sync.contentGenerationSections['1.1'].title, '项目理解（修订）');
  assert.equal(sync.contentGenerationSections['1.1'].status, 'success');
  assert.ok(sync.contentGenerationSections['2.2']);
  assert.equal(sync.contentGenerationSections['2.2'].content, '质量保证正文');
  assert.ok(!sync.contentGenerationSections['1.2']);
  assert.equal(sync.rulePageRecompile, true);
  assert.ok(sync.changedNodeIds.includes('2.2'));
  assert.ok(sync.changedNodeIds.includes('1.2'));
  assert.ok(sync.changedNodeIds.includes('1.1'));
  assert.equal(typeof sync.contentGenerationRuntime.content_revision, 'string');
  assert.equal((sync.contentGenerationTask as any).stats.content.current_words > 0, true);
  const savedLeaf = JSON.parse(JSON.stringify((sync.outlineData.outline[1] as any).children.find((node: any) => node.id === '2.2')));
  assert.equal(savedLeaf.content, '质量保证正文');
});

test('原有正文文件缺失/存在未引用文件时报错供 Agent 修复', () => {
  const plan = makePlan();
  const context = buildAdjustmentContext(plan);
  const dir = writeWorkspace(buildAdjustmentFiles(context));
  fs.rmSync(path.join(dir, '正文/1.1.md'));
  fs.writeFileSync(path.join(dir, '正文/orphan.md'), '孤儿', 'utf8');
  const parsed = readAdjustmentWorkspace(dir, context);
  assert.ok(parsed.errors.some((item) => item.includes('正文文件') && item.includes('缺失')));
  assert.ok(parsed.errors.some((item) => item.includes('未被目录引用')));
});

test('目录 JSON 非法或缺少 title 时抛错（触发 Agent 修复）', () => {
  const plan = makePlan();
  const context = buildAdjustmentContext(plan);
  const dir = writeWorkspace(buildAdjustmentFiles(context));
  fs.writeFileSync(path.join(dir, ADJUSTMENT_OUTLINE_FILE), '{bad json', 'utf8');
  assert.throws(() => readAdjustmentWorkspace(dir, context), /不是合法 JSON/);
  const files = buildAdjustmentFiles(context);
  const dir2 = writeWorkspace(files);
  const outline = JSON.parse(fs.readFileSync(path.join(dir2, ADJUSTMENT_OUTLINE_FILE), 'utf8'));
  delete outline.outline[0].title;
  fs.writeFileSync(path.join(dir2, ADJUSTMENT_OUTLINE_FILE), JSON.stringify(outline), 'utf8');
  assert.throws(() => readAdjustmentWorkspace(dir2, context), /缺少 title/);
  assert.equal(ADJUSTMENT_RESULT_FILE, '调整说明.md');
});

test('清空已有正文的小节标记 error，保留目录；未改动的失败小节保留原错误', () => {
  const plan = makePlan();
  plan.contentGenerationSections['1.2'].status = 'error';
  plan.contentGenerationSections['1.2'].error = '旧错误';
  const context = buildAdjustmentContext(plan);
  const dir = writeWorkspace(buildAdjustmentFiles(context));
  fs.writeFileSync(path.join(dir, '正文/1.1.md'), '', 'utf8');
  const parsed = readAdjustmentWorkspace(dir, context);
  const sync = syncAdjustmentToPlan(plan, parsed);
  assert.equal(sync.contentGenerationSections['1.1'].status, 'error');
  assert.match(sync.contentGenerationSections['1.1'].error || '', /正文已删除或为空|正文已删除/);
  assert.equal(sync.contentGenerationSections['1.2'].status, 'error');
  assert.equal(sync.contentGenerationSections['1.2'].error, '旧错误');
});
