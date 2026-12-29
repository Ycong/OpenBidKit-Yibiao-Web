import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { OpenXmlHelperService, TemplateLayoutFile } from '../openxml/service';
import {
  createBidTemplateService,
  type BidTemplateFieldDefinition,
  type BidTemplateRuleTableFill,
} from './bidTemplate';
import {
  checkRuleTableFills,
  checkTemplateLayout,
  collectLayoutFieldSlots,
  formatTemplateLayoutIssues,
} from './templateLayoutCheck';
import { buildPageReferenceIndex, validatePageReferenceText } from '../export/pageReferences';
import { exportWordWithOpenXml } from '../export/openxmlExport';

const ID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ID_TOC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ID_MISSING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const outline: Array<Record<string, unknown>> = [
  { id: ID_TOC, title: '目录', contentMode: 'directory-generate' },
  { id: ID_A, title: '投标函', contentMode: 'ai-generate', content: `见 {{YBPAGE:${ID_B}}}` },
  { id: ID_B, title: '技术方案', contentMode: 'ai-generate', content: '正文' },
];

const chapters = [
  { id: 'ch1', title: '投标函', auto_fill: true, start_block: 0, end_block: 2 },
  { id: 'ch2', title: '评分表', auto_fill: false, rule_page: true, start_block: 2, end_block: 3 },
];

const fields: BidTemplateFieldDefinition[] = [
  { id: 'f0001', name: '投标人名称', fill_by: 'ai', kind: 'text', section: '投标函' },
  { id: 'f0002', name: '评分项内容', fill_by: 'rule', kind: 'text', section: '评分表', table_id: 't1', row: 2 },
  { id: 'f0003', name: '页码', fill_by: 'rule', kind: 'text', section: '评分表', table_id: 't1', row: 2 },
  { id: 'f0004', name: '新建评分表', fill_by: 'rule', kind: 'table', subject: '评分表' },
];

function paragraph(text: string): Record<string, unknown> {
  return { type: 'paragraph', segments: [{ text }] };
}

function fieldParagraph(fieldId: string): Record<string, unknown> {
  return { type: 'paragraph', segments: [{ field_id: fieldId }] };
}

function makeLayout(): TemplateLayoutFile {
  return {
    version: 1,
    base_size: 10,
    blocks: [
      { type: 'paragraph', index: 0, segments: [{ text: '投标人名称：' }, { field_id: 'f0001' }] },
      { type: 'field', index: 1, field_id: 'f0004', blocks: [paragraph('（此处新建表格）')] },
      {
        type: 'table',
        index: 2,
        columns: [10, 50, 40],
        borders: true,
        rows: [
          { cells: [
            { column: 0, blocks: [paragraph('序号')] },
            { column: 1, blocks: [paragraph('评分项')] },
            { column: 2, blocks: [paragraph('页码')] },
          ] },
          { cells: [
            { column: 0, blocks: [paragraph('1')] },
            { column: 1, blocks: [fieldParagraph('f0002')] },
            { column: 2, blocks: [fieldParagraph('f0003')] },
          ] },
        ],
      },
    ],
  };
}

function makeRuleTables(): BidTemplateRuleTableFill[] {
  return [
    {
      field_ids: ['f0002', 'f0003'],
      rows: [
        { from: 2, cells: [{ column: 1, value: '实施方案' }, { column: 2, value: `{{YBPAGE:${ID_A}}}` }] },
        {
          like: 2,
          cells: [
            { column: 0, value: '2' },
            { column: 1, value: '售后服务' },
            { column: 2, value: `{{YBPAGE:${ID_A}:${ID_B}|text}}` },
          ],
        },
      ],
    },
    {
      slot: 'f0004',
      columns: ['序号', '评分因素', '响应说明'],
      rows: [{ group: '一、资格审查' }, { values: ['1', '营业执照', '完全响应'] }],
    },
  ];
}

const values = { f0001: { id: 'f0001', value: '示例公司' } };

test('checkTemplateLayout: 正常模板通过，并统计字段槽位、规则表与页码引用', () => {
  const layout = makeLayout();
  const slots = collectLayoutFieldSlots(layout);
  assert.equal(slots.length, 4);
  assert.deepEqual(slots.map((slot) => [slot.fieldId, slot.occurrence]), [
    ['f0001', 'inline'],
    ['f0004', 'block'],
    ['f0002', 'inline'],
    ['f0003', 'inline'],
  ]);
  const f0003 = slots.find((slot) => slot.fieldId === 'f0003');
  assert.ok(f0003?.tableKey);
  assert.equal(f0003?.tableRow, 2);
  assert.equal(f0003?.tableColumn, 2);

  const report = checkTemplateLayout(layout, { chapters, fields }, {
    ruleTables: makeRuleTables(),
    values,
    outline,
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.issues, []);
  assert.equal(report.summary.errors, 0);
  assert.equal(report.summary.warnings, 0);
  assert.equal(report.summary.fieldCount, 4);
  assert.equal(report.summary.slotCount, 4);
  assert.equal(report.summary.tableCount, 1);
  assert.equal(report.summary.ruleTableCount, 2);
  assert.equal(report.summary.pageRefCount, 3);
});

test('checkTemplateLayout: 字段槽位缺失与版式中多出未定义槽位都会报错', () => {
  const layout = makeLayout();
  // 删掉 f0001 的槽位，并在版式中留下一个 fields.json 里没有的 f9999。
  (layout.blocks[0] as { segments: Array<Record<string, unknown>> }).segments = [
    { text: '投标人名称：' },
    { field_id: 'f9999' },
  ];
  const report = checkTemplateLayout(layout, { chapters, fields }, {
    ruleTables: makeRuleTables(),
    values,
    outline,
  });
  assert.equal(report.ok, false);
  const missing = report.issues.find((issue) => issue.code === 'field_slot_missing');
  assert.ok(missing);
  assert.equal(missing.fieldId, 'f0001');
  assert.match(missing.message, /找不到对应的字段槽位/);
  const unknown = report.issues.find((issue) => issue.code === 'field_slot_unknown');
  assert.ok(unknown);
  assert.equal(unknown.fieldId, 'f9999');
  assert.match(unknown.message, /没有对应的字段定义/);
  assert.ok(report.summary.errors >= 2);
});

test('checkTemplateLayout: 重复字段定义、重复规则表与重复章节都会报错', () => {
  const duplicateFields: BidTemplateFieldDefinition[] = [
    ...fields,
    { id: 'f0001', name: '重复的投标人名称', fill_by: 'ai', kind: 'text' },
  ];
  const ruleTables = [...makeRuleTables(), makeRuleTables()[0]];
  const report = checkTemplateLayout(makeLayout(), { chapters: [...chapters, { ...chapters[0] }], fields: duplicateFields }, {
    ruleTables,
    values,
    outline,
  });
  assert.ok(report.issues.some((issue) => issue.code === 'field_duplicate_id' && issue.fieldId === 'f0001'));
  assert.ok(report.issues.some((issue) => issue.code === 'rule_table_duplicate' && issue.tableId === 'T1'));
  assert.ok(report.issues.some((issue) => issue.code === 'chapter_duplicate_id' && issue.chapterId === 'ch1'));
  assert.equal(report.ok, false);
});

test('checkTemplateLayout: 章节块范围、字段表格行号与版式网格越界都会报错', () => {
  const outOfRangeFields: BidTemplateFieldDefinition[] = fields.map((field) => (
    field.id === 'f0002' ? { ...field, row: 5 } : field
  ));
  const layout = makeLayout();
  const table = layout.blocks[2] as { columns: number[] };
  // 网格只声明两列，但行内单元格到第 3 列。
  table.columns = [20, 80];
  const ruleTables: BidTemplateRuleTableFill[] = [{
    field_ids: ['f0002', 'f0003'],
    rows: [
      { from: 2, cells: [{ column: 1, value: 'x' }, { column: 9, value: '越界列' }] },
      { from: 9, cells: [{ column: 2, value: '越界行' }] },
    ],
  }];
  const report = checkTemplateLayout(layout, {
    chapters: [...chapters, { id: 'bad', title: '越界章节', start_block: 0, end_block: 99 }],
    fields: outOfRangeFields,
  }, { ruleTables, values, outline });
  assert.ok(report.issues.some((issue) => issue.code === 'chapter_range_out_of_bounds' && issue.chapterId === 'bad'));
  assert.ok(report.issues.some((issue) => issue.code === 'field_row_mismatch' && issue.fieldId === 'f0002'));
  assert.ok(report.issues.some((issue) => issue.code === 'layout_table_grid_overflow'));
  assert.ok(report.issues.some((issue) => issue.code === 'rule_table_column_out_of_range' && issue.column === 9));
  assert.ok(report.issues.some((issue) => issue.code === 'rule_table_row_out_of_range' && issue.row === 9));
  assert.equal(report.ok, false);
});

test('checkRuleTableFills: from/like 顺序、目标字段、单元格列与新建表形状边界', () => {
  const layout = makeLayout();
  const issues = checkRuleTableFills(layout, fields, [
    // from 未递增 + 列超出网格 + 非规则格 warning + 不存在的列。
    {
      field_ids: ['f0002', 'f0003'],
      rows: [
        { from: 2, cells: [{ column: 0, value: '非规则格' }, { column: 1, value: 'A' }, { column: 9, value: '越界' }, { column: 4, value: '不存在' }] },
        { from: 2, cells: [{ column: 1, value: 'B' }] },
        { like: 99, cells: [{ column: 1, value: 'C' }] },
      ],
    },
    // 照原表填写却给了 columns；未知字段；非规则字段。
    { field_ids: ['f0002', 'f0003'], columns: ['多余列'], rows: [] },
    { field_ids: ['f9999'], rows: [] },
    { field_ids: ['f0001'], rows: [] },
    // 表格位置：未知、rebuild、列重复/只有一列、值列数不一致、只有分组行。
    { slot: 'f9999', columns: ['A', 'B'], rows: [{ values: ['1', '2'] }] },
    { slot: 'f0004', rebuild: true, columns: ['A', 'B'], rows: [{ values: ['1', '2'] }] },
    { slot: 'f0004', columns: ['A', 'B'], rows: [{ values: ['1', '2'] }] },
    { slot: 'f0004', columns: ['仅一列'], rows: [{ values: ['1'] }] },
    { slot: 'f0004', columns: ['A', 'B', 'C'], rows: [{ values: ['1', '2'] }] },
    { slot: 'f0004', columns: ['A', 'B'], rows: [{ group: '只有分组' }] },
  ]);
  const codes = issues.map((issue) => issue.code);
  assert.ok(codes.includes('rule_table_from_not_increasing'));
  assert.ok(codes.includes('rule_table_column_out_of_range'));
  assert.ok(codes.includes('rule_table_column_not_rule'));
  assert.ok(codes.includes('rule_table_column_missing'));
  assert.ok(codes.includes('rule_table_row_out_of_range'));
  assert.ok(codes.includes('rule_table_columns_not_allowed'));
  assert.ok(codes.includes('rule_table_field_unknown'));
  assert.ok(codes.includes('rule_table_field_not_rule'));
  assert.ok(codes.includes('rule_table_slot_unknown'));
  assert.ok(codes.includes('rule_table_slot_rebuild'));
  assert.ok(codes.includes('rule_table_duplicate'));
  assert.ok(codes.includes('rule_table_rebuild_columns'));
  assert.ok(codes.includes('rule_table_values_length'));
  assert.ok(codes.includes('rule_table_rows_empty'));
  // 同一条校验结果错误优先格式化。
  const formatted = formatTemplateLayoutIssues(issues, 2);
  assert.match(formatted, /另有 \d+ 项/);
  // 合法的 rebuild（columns + values/group 行）应通过。
  assert.deepEqual(checkRuleTableFills(layout, fields, [{
    field_ids: ['f0002', 'f0003'],
    rebuild: true,
    columns: ['评分项', '页码'],
    rows: [{ values: ['实施方案', '第 3 页'] }, { group: '一、资格审查' }],
  }]), []);
});

test('页码引用: 校验节点存在、目录目标、范围顺序与格式边界', () => {
  const index = buildPageReferenceIndex(outline);
  const codes = (text: string) => validatePageReferenceText(text, index).map((issue) => issue.code);
  assert.deepEqual(codes(`见 {{YBPAGE:${ID_A}}} 与 {{YBPAGE:${ID_B}|text}}`), []);
  assert.deepEqual(codes(`见 {{YBPAGE:${ID_A}:${ID_B}|text}}`), []);
  assert.ok(codes(`{{YBPAGE:${ID_MISSING}}}`).includes('page_ref_unknown_target'));
  assert.ok(codes(`{{YBPAGE:${ID_B}:${ID_A}}}`).includes('page_ref_range_reversed'));
  assert.ok(codes(`{{YBPAGE:${ID_TOC}}}`).includes('page_ref_directory_target'));
  assert.ok(codes('{{YBPAGE:not-a-uuid}}').includes('page_ref_invalid'));
  assert.ok(codes('{{页码:3}}').includes('page_ref_unrecognized'));
  assert.ok(codes(`{{YBPAGE:${ID_A}`).includes('page_ref_unclosed'));
  assert.deepEqual(codes('没有页码引用'), []);
});

test('checkTemplateLayout: 规则表与字段值里的非法页码引用带路径返回', () => {
  const ruleTables = makeRuleTables();
  ruleTables[0].rows[0].cells![1].value = `{{YBPAGE:${ID_MISSING}}}`;
  const report = checkTemplateLayout(makeLayout(), { chapters, fields }, {
    ruleTables,
    values: { f0001: { id: 'f0001', value: '{{页码:3}}' } },
    outline,
  });
  const unknown = report.issues.find((issue) => issue.code === 'page_ref_unknown_target');
  assert.ok(unknown);
  assert.equal(unknown.path, 'ruleTables[0].rows[0].cells[1].value');
  const unrecognized = report.issues.find((issue) => issue.code === 'page_ref_unrecognized');
  assert.ok(unrecognized);
  assert.equal(unrecognized.fieldId, 'f0001');
  assert.equal(report.ok, false);
});

test('checkBidTemplateLayout/saveBidTemplateFields: 保存前拦截越界规则表，通过后生成检查报告', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-layout-check-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const projectId = 21;
    const dir = path.join(dataDir, String(projectId), 'workspace', 'technical-plan', 'bid-template');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'template-final.docx'), 'docx');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
      version: 1,
      extractedAt: new Date().toISOString(),
      sourceDocxPaths: [],
      chapters,
      warnings: [],
    }));
    fs.writeFileSync(path.join(dir, 'fields.json'), JSON.stringify({ version: 2, chapters, fields }));
    fs.writeFileSync(path.join(dir, 'field-values.json'), JSON.stringify(values));
    let fillCalls = 0;
    const openXml = {
      executablePath: '/fake/openxmlhelper',
      isAvailable: () => true,
      readTemplateLayout: async () => makeLayout(),
      fillTemplateFields: async () => {
        fillCalls += 1;
        return { ok: true };
      },
    } as unknown as OpenXmlHelperService;
    const service = createBidTemplateService({ prisma: {} as never, openXml });

    const report = await service.checkBidTemplateLayout(projectId, { outline });
    assert.equal(report.ok, true);
    assert.equal(report.summary.fieldCount, 4);
    assert.equal(report.summary.slotCount, 4);
    assert.ok(fs.existsSync(path.join(dir, 'layout-check.json')));
    const savedReport = JSON.parse(fs.readFileSync(path.join(dir, 'layout-check.json'), 'utf8')) as { scope: string; summary: { fieldCount: number } };
    assert.equal(savedReport.scope, 'bid-template');
    assert.equal(savedReport.summary.fieldCount, 4);

    await assert.rejects(
      () => service.saveBidTemplateFields(projectId, [], [{
        field_ids: ['f0002', 'f0003'],
        rows: [{ from: 9, cells: [{ column: 1, value: 'x' }] }],
      }]),
      /规则表校验失败：.*只有 2 行/,
    );
    assert.equal(fillCalls, 0);

    const saved = await service.saveBidTemplateFields(projectId, [{ id: 'f0001', value: '示例公司（更新）' }], makeRuleTables());
    assert.equal(fillCalls, 1);
    assert.equal(saved.ok, true);
    assert.equal(saved.filled, true);
    assert.ok(Array.isArray(saved.warnings));
    assert.ok(fs.existsSync(path.join(dir, 'rule-tables.json')));
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('exportWordWithOpenXml: 导出前版式校验问题随 warnings 返回', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-export-preflight-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const projectId = 31;
    const workspaceDir = path.join(dataDir, String(projectId), 'workspace');
    const dir = path.join(workspaceDir, 'technical-plan', 'bid-template');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'template-final.docx'), 'docx');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
      version: 1,
      extractedAt: new Date().toISOString(),
      sourceDocxPaths: [],
      chapters: [{ id: 'ch1', title: '投标函', auto_fill: true, start_block: 0, end_block: 1 }],
      warnings: [],
    }));
    fs.writeFileSync(path.join(dir, 'fields.json'), JSON.stringify({
      version: 2,
      fields: [{ id: 'f0001', name: '投标人名称', fill_by: 'ai', kind: 'text' }],
    }));
    const badLayout: TemplateLayoutFile = {
      version: 1,
      base_size: 10,
      blocks: [{ type: 'paragraph', index: 0, segments: [{ text: '没有字段槽位' }] }],
    };
    const openXml = {
      executablePath: '/fake/openxmlhelper',
      isAvailable: () => true,
      readTemplateLayout: async () => badLayout,
      createRestrictedHtmlDocx: async () => ({
        bytes: Buffer.from('docx-bytes'),
        roles: [],
        imageWarnings: [],
        businessFieldIds: [],
        businessWarnings: [],
        pendingMarkCount: 0,
        toc: null,
        tocOnlyBytes: null,
        pageRefs: null,
      }),
      fillTocPageNumbers: async (_workspace: string, bytes: Buffer) => ({ bytes, missingCount: 0, refMissingCount: 0 }),
    } as unknown as OpenXmlHelperService;

    const result = await exportWordWithOpenXml({
      project_name: '测试项目',
      outline: [{ id: 'ch1', title: '投标函' }],
      base_dir: workspaceDir,
      export_format: {},
    }, { prisma: {} as never, projectId, openXml });
    assert.ok(result.warnings.some((warning) => warning.includes('商务模板版式校验') && warning.includes('f0001')));
    assert.ok(fs.existsSync(path.join(dir, 'layout-check.json')));
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
