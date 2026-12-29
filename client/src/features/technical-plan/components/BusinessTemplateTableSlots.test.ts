import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTableSlotFills, createTableSlotDrafts } from './BusinessTemplateTableSlots';

const fields = [
  { id: 't1', name: '新增评分表', kind: 'table', fill_by: 'rule', subject: '评分因素页码检索表' },
  { id: 'x1', name: '普通字段', kind: 'text' },
];

test('table-slot: 从已保存 rule_tables 恢复列与行，未保存时用默认列', () => {
  const drafts = createTableSlotDrafts(fields, [{
    slot: 't1',
    columns: ['序号', '评分因素', '页码'],
    rows: [
      { group: '一、资格审查' },
      { values: ['1', '营业执照', '{{YBPAGE:node-1}}'] },
    ],
  }]);
  assert.deepEqual(drafts.t1, {
    columns: ['序号', '评分因素', '页码'],
    rows: [{ group: '一、资格审查' }, { values: ['1', '营业执照', '{{YBPAGE:node-1}}'] }],
  });
  const fallback = createTableSlotDrafts(fields, []);
  assert.equal(fallback.t1.columns.length, 4);
  assert.equal(fallback.t1.rows.length, 1);
});

test('table-slot: 保存时过滤空行/空分组，补齐列数并生成 slot rule_tables', () => {
  const drafts = {
    t1: {
      columns: ['序号', '内容', '页码'],
      rows: [
        { group: '一、资格审查' },
        { group: '   ' },
        { values: ['1', '营业执照'] },
        { values: ['', ' ', ''] },
      ],
    },
  };
  const fills = buildTableSlotFills(fields, drafts);
  assert.deepEqual(fills, [{
    slot: 't1',
    columns: ['序号', '内容', '页码'],
    rows: [
      { group: '一、资格审查' },
      { values: ['1', '营业执照', ''] },
    ],
  }]);
  assert.deepEqual(buildTableSlotFills(fields, { t1: { columns: ['列'], rows: [{ values: [''] }] } }), []);
});
