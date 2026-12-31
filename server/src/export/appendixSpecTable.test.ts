import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAppendixSpecsToHtml, mapAppendixSpecToGeneratedTable } from './appendixSpecTable';
import { assembleWholeDocumentHtml } from './openxmlExport';
import type { AppendixSpec, AppendixTable2D } from '../technical-plan/appendixSpecs';

function buildSpecTable(): AppendixTable2D {
  return {
    rows: [
      [{ text: '序号', rowspan: 1, colspan: 1 }, { text: '设备名称', rowspan: 1, colspan: 2 }],
      [{ text: '1', rowspan: 2, colspan: 1 }, { text: '挖掘机', rowspan: 1, colspan: 1 }, { text: '2', rowspan: 1, colspan: 1 }],
      [{ text: '装载机', rowspan: 1, colspan: 1 }, { text: '1', rowspan: 1, colspan: 1 }],
      [{ text: '合计', rowspan: 1, colspan: 1 }, { text: '—', rowspan: 1, colspan: 2 }],
    ],
    logical_col_count: 3,
    header_row_count: 1,
    has_total_row: true,
  };
}

function buildSpec(): AppendixSpec {
  return {
    node_id: 'app-1',
    original_title: '附表一 设备表',
    raw_text: '附表一 设备表',
    tables_2d: [buildSpecTable()],
  };
}

const TABLE_MARKDOWN = [
  '| 序号 | 设备名称 | 规格型号 |',
  '| --- | --- | --- |',
  '| 1 | 挖掘机 | 2 |',
  '| 2 | 装载机 | 1 |',
  '| 合计 | — |  |',
].join('\n');

test('appendixSpecTable: 按逻辑网格映射原表行/列合并，行起点跳过被 rowspan 占用的列', () => {
  const full = mapAppendixSpecToGeneratedTable(buildSpecTable(), [
    { cells: [{}, {}, {}] },
    { cells: [{}, {}, {}] },
    { cells: [{}, {}, {}] },
    { cells: [{}, {}, {}] },
  ]);
  assert.equal(full.ok, true);
  if (!full.ok) return;
  assert.equal(full.mapping.rows[0][0].generatedCell, 0);
  assert.deepEqual([full.mapping.rows[0][1].colSpan, full.mapping.rows[0][1].rowSpan], [2, 1]);
  assert.deepEqual(full.mapping.rows[0][1].sources, [
    { generatedRow: 0, generatedCell: 1 },
    { generatedRow: 0, generatedCell: 2 },
  ]);
  assert.deepEqual([full.mapping.rows[1][0].rowSpan, full.mapping.rows[1][0].generatedCell], [2, 0]);
  assert.equal(full.mapping.rows[1][0].sources, undefined);
  assert.equal(full.mapping.rows[2][0].generatedCell, 1);
  assert.equal(full.mapping.rows[2][1].generatedCell, 2);
  assert.equal(full.mapping.rows[3][0].generatedCell, 0);
  assert.equal(full.mapping.rows[3][1].generatedCell, 1);
});

test('appendixSpecTable: 正文只保留原表起点单元格时按单元格起点顺序映射', () => {
  const origin = mapAppendixSpecToGeneratedTable(buildSpecTable(), [
    { cells: [{}, {}] },
    { cells: [{}, {}, {}] },
    { cells: [{}, {}] },
    { cells: [{}, {}] },
  ]);
  assert.equal(origin.ok, true);
  if (!origin.ok) return;
  assert.equal(origin.mapping.rows[0].length, 2);
  assert.equal(origin.mapping.rows[1].length, 3);
  assert.equal(origin.mapping.rows[2].length, 2);
  assert.equal(origin.mapping.rows[3].length, 2);
  assert.deepEqual(origin.mapping.rows[2].map((cell) => cell.generatedCell), [0, 1]);
});

test('appendixSpecTable: 行数或列数不匹配时返回失败而不错误合并', () => {
  const rowMismatch = mapAppendixSpecToGeneratedTable(buildSpecTable(), [
    { cells: [{}, {}, {}] },
  ]);
  assert.equal(rowMismatch.ok, false);
  if (!rowMismatch.ok) assert.match(rowMismatch.reason, /行数不一致/);
  const colMismatch = mapAppendixSpecToGeneratedTable(buildSpecTable(), [
    { cells: [{}, {}] },
    { cells: [{}, {}] },
    { cells: [{}, {}] },
    { cells: [{}, {}] },
  ]);
  assert.equal(colMismatch.ok, false);
  if (!colMismatch.ok) assert.match(colMismatch.reason, /列数不一致/);
});

test('appendixSpecTable: OpenXML 组装按原表恢复 rowspan/colspan 且保留当前正文文本', async () => {
  const assembled = await assembleWholeDocumentHtml([{
    id: 'app-1',
    title: '拟投入本工程的主要施工设备表',
    contentMode: 'engineering-appendix',
    content: TABLE_MARKDOWN,
  }], { appendixSpecs: { 'app-1': buildSpec() } });
  assert.equal(assembled.warnings.length, 0);
  assert.match(assembled.html, /<th colspan="2">设备名称(?:<br\s*\/?>|\n)规格型号<\/th>/);
  assert.match(assembled.html, /<td rowspan="2">1<\/td>/);
  assert.match(assembled.html, /<td>装载机<\/td><td>1<\/td>/);
  assert.match(assembled.html, /<td colspan="2">—<\/td>/);
  assert.doesNotMatch(assembled.html, /<th>规格型号<\/th>/);
});

test('appendixSpecTable: 原表结构不匹配时保留普通表格并给出告警', () => {
  const warnings: string[] = [];
  const html = '<table><thead><tr><th>序号</th><th>名称</th></tr></thead><tbody><tr><td>1</td><td>A</td></tr></tbody></table>';
  const applied = applyAppendixSpecsToHtml(html, buildSpec(), warnings, '1 设备表');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /第 1 张表格.*行数不一致.*未应用原表合并结构/);
  assert.equal(applied, html);
});
