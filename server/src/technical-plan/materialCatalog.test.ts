import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMaterialCatalog } from './materialCatalog';

function buildStore(overrides: Record<string, any> = {}) {
  const appendixSpecs = {
    'app-1': {
      node_id: 'app-1',
      original_title: '附表一 设备表',
      raw_text: '附表一 设备表',
      tables_2d: [{ rows: [[{ text: '序号', rowspan: 1, colspan: 2 }]], logical_col_count: 2, header_row_count: 1, has_total_row: false }],
    },
    'app-2': {
      node_id: 'app-2',
      original_title: '附表二 劳动力表',
      raw_text: '附表二 劳动力表',
      tables_2d: [],
    },
  };
  const plan = {
    bidSectionMode: 'multiple',
    bidSections: [{ id: 's1', selected: true }],
    outlineMode: 'response-file',
    outlineData: {
      project_overview: '项目概述',
      outline: [
        { id: '1', title: '项目理解', contentMode: 'ai-generate' },
        { id: 'app-1', title: '设备表', contentMode: 'engineering-appendix' },
      ],
    },
    globalFacts: [{ title: '工期', content: '180 天' }],
    globalFactsTask: { status: 'success' },
    bidAnalysisTasks: {
      projectInfo: { status: 'success', content: '项目信息正文' },
      techRequirements: { status: 'success', content: '技术要求正文' },
      businessScoring: { status: 'success', content: '商务评分正文' },
    },
    techRequirements: '备用技术要求',
    pricedBoqFile: { fileName: '已标价清单.pdf' },
    contentGenerationOptions: { tableRequirement: 'heavy' },
    referenceKnowledgeDocumentIds: ['kb-1'],
    ...overrides,
  };
  return {
    plan,
    store: {
      loadTechnicalPlan: async () => plan,
      readTenderMarkdown: async () => '招标文件正文',
      readPricedBoqMarkdown: async () => '清单正文',
      readAppendixSpecs: async () => appendixSpecs,
    },
  };
}

test('materialCatalog: 注册核心材料并收集桌面约定的工作区文件', async () => {
  const { store } = buildStore();
  const catalog = createMaterialCatalog({ store });
  assert.deepEqual(catalog.MATERIAL_IDS, [
    'tender.markdown',
    'tender.originals',
    'tender.analysis',
    'project.settings',
    'outline.tree',
    'facts.global',
    'uploads.priced_boq',
  ]);
  const files = await catalog.collectWorkspaceFiles([
    'tender.markdown',
    'tender.originals',
    'tender.analysis',
    'project.settings',
    'outline.tree',
    'facts.global',
    'uploads.priced_boq',
  ]);
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  assert.equal(byPath.get('材料/招标文件原文.md'), '招标文件正文\n');
  assert.equal(byPath.get('材料/招标关键信息与评分要求.md'), '## 项目概述\n项目概述\n\n## 项目信息\n项目信息正文\n\n## 技术要求\n技术要求正文\n\n## 商务评分要求\n商务评分正文\n');
  assert.equal(byPath.get('材料/技术评分要求.md'), '技术要求正文\n');
  assert.equal(byPath.get('材料/商务评分要求.md'), '商务评分正文\n');
  assert.match(byPath.get('材料/招标附表原表二维结构.json') || '', /"app-1"/);
  assert.match(byPath.get('材料/招标附表原表二维结构.json') || '', /"app-2"/);
  const settings = JSON.parse(byPath.get('材料/项目属性与生成配置.json') || '{}');
  assert.equal(settings.bidSectionMode, 'multiple');
  assert.equal(settings.globalFactsMode, 'fabricate');
  assert.deepEqual(settings.selectedBidSection, { id: 's1', selected: true });
  const outline = JSON.parse(byPath.get('材料/投标文件目录.json') || '{}').outline;
  assert.equal(outline[0].number, '1');
  assert.match(byPath.get('材料/投标文件目录.md') || '', /1 项目理解（通用AI生成）/);
  assert.match(byPath.get('材料/投标文件目录.md') || '', /2 设备表（工程附表）/);
  assert.equal(byPath.get('材料/全局事实设定.md'), '## 工期\n180 天\n');
  assert.equal(byPath.get('材料/已上传已标价工程量清单.md'), '清单正文\n');
  assert.match(byPath.get('材料/已上传已标价工程量清单信息.json') || '', /已标价清单.pdf/);
  assert.equal(byPath.get('材料/已上传已标价工程量清单信息.json'), '{\n  "fileName": "已标价清单.pdf"\n}\n');
});

test('materialCatalog: 附表原表规格按目标节点裁剪并可挂载到独立工作区', async () => {
  const { store } = buildStore();
  const catalog = createMaterialCatalog({ store });
  const scoped = await catalog.collectWorkspaceFiles(['tender.originals'], { targetNodeIds: ['app-1'] });
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].path, '材料/招标附表原表二维结构.json');
  const scopedJson = JSON.parse(scoped[0].content);
  assert.deepEqual(Object.keys(scopedJson), ['app-1']);
  assert.equal(scopedJson['app-1'].tables_2d[0].logical_col_count, 2);

  const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-material-catalog-'));
  try {
    const mounted = await catalog.mountToWorkspace(['tender.originals', 'facts.global'], targetDir, { targetNodeIds: ['app-1'] });
    assert.deepEqual(mounted.map((file) => file.path).sort(), ['材料/全局事实设定.md', '材料/招标附表原表二维结构.json']);
    assert.equal(fs.readFileSync(path.join(targetDir, '材料/全局事实设定.md'), 'utf8'), '## 工期\n180 天\n');
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(targetDir, '材料/招标附表原表二维结构.json'), 'utf8'))), ['app-1']);
  } finally {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
});

test('materialCatalog: 缺少可选读取来源时安全降级且未知材料 ID 报错', async () => {
  const catalog = createMaterialCatalog({
    store: {
      loadTechnicalPlan: async () => ({ outlineData: { outline: [] } }),
    },
  });
  assert.equal(await catalog.has('tender.originals'), false);
  const files = await catalog.collectWorkspaceFiles(['tender.originals']);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, '材料/招标附表原表二维结构.json');
  assert.equal(files[0].content, '{}\n');
  await assert.rejects(() => catalog.has('global-facts'), /未注册的材料 ID/);
  await assert.rejects(() => catalog.read('not.registered'), /未注册的材料 ID/);
  await assert.rejects(() => catalog.collectWorkspaceFiles(['not.registered']), /未注册的材料 ID/);
});
