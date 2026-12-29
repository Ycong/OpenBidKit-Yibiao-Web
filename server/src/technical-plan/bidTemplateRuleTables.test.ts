import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TemplateLayoutFile } from '../openxml/service';
import { mergeRuleTableFills, type BidTemplateRuleTableFill } from './bidTemplate';
import {
  collectRuleTableSpecs,
  generateRuleTablesWithRepair,
  normalizeRuleTableGeneration,
  type RuleTableLayoutField,
} from './bidTemplateRuleTables';

const fields: RuleTableLayoutField[] = [
  { id: 'f0001', name: '页码', fill_by: 'rule', kind: 'text', section: '评分因素页码检索表' },
  { id: 'f0002', name: '页码（2）', fill_by: 'rule', kind: 'text', section: '评分因素页码检索表' },
  { id: 'f0009', name: '新增评分表', fill_by: 'rule', kind: 'table', subject: '评分因素页码检索表' },
];

const layout: TemplateLayoutFile = {
  version: 1,
  base_size: 10,
  blocks: [
    { type: 'paragraph', index: 0, segments: [{ text: '评分因素页码检索表' }] },
    {
      type: 'table',
      index: 1,
      columns: [10, 60, 30],
      borders: true,
      rows: [
        { cells: [
          { column: 0, blocks: [{ type: 'paragraph', segments: [{ text: '序号' }] }] },
          { column: 1, blocks: [{ type: 'paragraph', segments: [{ text: '评分因素' }] }] },
          { column: 2, blocks: [{ type: 'paragraph', segments: [{ text: '页码' }] }] },
        ] },
        { cells: [
          { column: 0, blocks: [{ type: 'paragraph', segments: [{ text: '1' }] }] },
          { column: 1, blocks: [{ type: 'paragraph', segments: [{ text: '产品认证' }] }] },
          { column: 2, blocks: [{ type: 'paragraph', segments: [{ field_id: 'f0001' }] }] },
        ] },
        { cells: [
          { column: 0, blocks: [{ type: 'paragraph', segments: [{ text: '2' }] }] },
          { column: 1, blocks: [{ type: 'paragraph', segments: [{ text: '售后服务' }] }] },
          { column: 2, blocks: [{ type: 'paragraph', segments: [{ field_id: 'f0002' }] }] },
        ] },
      ],
    },
  ],
};

test('collectRuleTableSpecs: 提取规则字段清单表结构与 table 槽位', () => {
  const specs = collectRuleTableSpecs(layout, fields);
  assert.equal(specs.tables.length, 1);
  const table = specs.tables[0];
  assert.equal(table.table_id, 'T1');
  assert.equal(table.row_count, 3);
  assert.equal(table.grid_columns, 3);
  assert.deepEqual(table.field_ids, ['f0001', 'f0002']);
  assert.equal(table.rows[1].cells[2].rule_field_id, 'f0001');
  assert.equal(table.rows[1].cells[2].rule_field_name, '页码');
  assert.equal(table.rows[0].cells[2].rule_field_id, undefined);
  assert.equal(specs.slots.length, 1);
  assert.equal(specs.slots[0].slot, 'f0009');
});

test('normalizeRuleTableGeneration: 规范清单表 from/like、槽位新建表与未决项', () => {
  const specs = collectRuleTableSpecs(layout, fields);
  const raw = {
    tables: [{
      table_id: 'T1',
      rows: [
        { from: 2, values: { 2: '{{YBPAGE:node-1}}', 1: '非规则列应忽略', 9: '超列应忽略', 0: '1' } },
        { from: 3, values: { 2: '{{YBPAGE:node-2|text}}' } },
        { like: 2, values: { 0: '3', 1: '新增条款', 2: '{{YBPAGE:node-3}}' } },
        { from: 1, values: { 2: '表头行没有规则格，应忽略' } },
      ],
    }],
    slots: [{
      slot: 'f0009',
      columns: ['序号', '评审因素', '页码'],
      rows: [{ group: '一、资格审查' }, { values: ['1', '营业执照', '{{YBPAGE:node-1}}', '多出的一格'] }],
    }],
    unresolved: [{ table_id: 'T1', row: 2, column: '页码', reason: '资信库暂无对应证明' }],
  };
  const result = normalizeRuleTableGeneration(raw, specs);
  assert.equal(result.tableCount, 2);
  assert.equal(result.rowCount, 5);
  assert.deepEqual(result.ruleTables[0], {
    field_ids: ['f0001', 'f0002'],
    rows: [
      { from: 2, cells: [{ column: 2, value: '{{YBPAGE:node-1}}' }] },
      { from: 3, cells: [{ column: 2, value: '{{YBPAGE:node-2|text}}' }] },
      { like: 2, cells: [{ column: 0, value: '3' }, { column: 1, value: '新增条款' }, { column: 2, value: '{{YBPAGE:node-3}}' }] },
    ],
  });
  assert.deepEqual(result.ruleTables[1], {
    slot: 'f0009',
    columns: ['序号', '评审因素', '页码'],
    rows: [{ group: '一、资格审查' }, { values: ['1', '营业执照', '{{YBPAGE:node-1}}'] }],
  });
  assert.equal(result.unresolved.length, 1);
  assert.equal(result.unresolved[0].reason, '资信库暂无对应证明');
  assert.ok(result.warnings.some((warning) => warning.includes('不是规则格')));
  assert.ok(result.warnings.some((warning) => warning.includes('超出网格列范围')));
  assert.ok(result.warnings.some((warning) => warning.includes('不一致')));
});

test('normalizeRuleTableGeneration: 原地填写行号不递增时忽略并告警', () => {
  const specs = collectRuleTableSpecs(layout, fields);
  const result = normalizeRuleTableGeneration({
    tables: [{ table_id: 'T1', rows: [
      { from: 3, values: { 2: 'A' } },
      { from: 2, values: { 2: 'B' } },
    ] }],
  }, specs);
  assert.deepEqual(result.ruleTables[0].rows, [{ from: 3, cells: [{ column: 2, value: 'A' }] }]);
  assert.ok(result.warnings.some((warning) => warning.includes('未递增')));
});

test('mergeRuleTableFills: 手工 from 修改保留 AI 补行与其它原表行', () => {
  const persisted: BidTemplateRuleTableFill[] = [{
    field_ids: ['f1'],
    rows: [
      { from: 2, cells: [{ column: 2, value: 'AI 原值' }] },
      { like: 2, cells: [{ column: 0, value: '3' }, { column: 1, value: 'AI 新增行' }, { column: 2, value: '{{YBPAGE:abc}}' }] },
      { from: 3, cells: [{ column: 2, value: 'AI 第 3 行' }] },
    ],
  }];
  const incoming: BidTemplateRuleTableFill[] = [{
    field_ids: ['f1'],
    rows: [{ from: 2, cells: [{ column: 2, value: '手工修改' }] }],
  }];
  const merged = mergeRuleTableFills(persisted, incoming);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].rows, [
    { from: 2, cells: [{ column: 2, value: '手工修改' }] },
    { like: 2, cells: [{ column: 0, value: '3' }, { column: 1, value: 'AI 新增行' }, { column: 2, value: '{{YBPAGE:abc}}' }] },
    { from: 3, cells: [{ column: 2, value: 'AI 第 3 行' }] },
  ]);
});

test('mergeRuleTableFills: 修改原表行不重排 AI 追加在末尾的 like 行', () => {
  const persisted: BidTemplateRuleTableFill[] = [{
    field_ids: ['f1'],
    rows: [
      { from: 2, cells: [{ column: 2, value: 'AI 原值' }] },
      { from: 3, cells: [{ column: 2, value: 'AI 第 3 行' }] },
      { like: 2, cells: [{ column: 0, value: '3' }, { column: 1, value: 'AI 新增行' }, { column: 2, value: '页' }] },
    ],
  }];
  const incoming: BidTemplateRuleTableFill[] = [{
    field_ids: ['f1'],
    rows: [{ from: 2, cells: [{ column: 2, value: '手工修改' }] }],
  }];
  const merged = mergeRuleTableFills(persisted, incoming);
  assert.deepEqual(merged[0].rows.map((row) => row.from ?? `like${row.like}`), [2, 3, 'like2']);
  assert.deepEqual(merged[0].rows[0].cells, [{ column: 2, value: '手工修改' }]);
});

test('generateRuleTablesWithRepair: 回填校验失败时把错误与上一轮输出回传 AI 并重试', async () => {
  const specs = collectRuleTableSpecs(layout, fields);
  const raw = {
    tables: [{ table_id: 'T1', rows: [{ from: 2, values: { 2: '{{YBPAGE:node-1}}' } }] }],
    slots: [{
      slot: 'f0009',
      columns: ['序号', '评审因素', '页码'],
      rows: [{ values: ['1', '营业执照', '{{YBPAGE:node-1}}'] }],
    }],
    unresolved: [],
  };
  const requests: Array<Record<string, unknown>> = [];
  let fillAttempts = 0;
  const result = await generateRuleTablesWithRepair({
    specs,
    context: {},
    requestJson: async (request) => {
      requests.push(request);
      return raw;
    },
    fill: async () => {
      fillAttempts += 1;
      if (fillAttempts === 1) throw new Error('规则表 T1 第 2 行第 3 列页码引用无效');
    },
  });
  assert.equal(requests.length, 2);
  assert.equal(fillAttempts, 2);
  assert.equal(result.repairRounds, 1);
  assert.equal(result.tableCount, 2);
  const repairMessages = requests[1].messages as Array<{ role: string; content: string }>;
  assert.equal(repairMessages.length, 4);
  assert.equal(repairMessages[2].role, 'assistant');
  assert.match(repairMessages[2].content, /T1/);
  assert.match(repairMessages[3].content, /规则表 T1 第 2 行第 3 列页码引用无效/);
});

test('generateRuleTablesWithRepair: 超过最大修复轮数后抛出校验错误', async () => {
  const specs = collectRuleTableSpecs(layout, fields);
  const raw = {
    tables: [{ table_id: 'T1', rows: [{ from: 2, values: { 2: '{{YBPAGE:node-1}}' } }] }],
  };
  let calls = 0;
  await assert.rejects(
    generateRuleTablesWithRepair({
      specs,
      context: {},
      maxRepairRounds: 1,
      requestJson: async () => {
        calls += 1;
        return raw;
      },
      fill: async () => {
        throw new Error('仍不合格');
      },
    }),
    /已尝试 AI 修复 1 轮.*仍不合格/,
  );
  assert.equal(calls, 2);
});
