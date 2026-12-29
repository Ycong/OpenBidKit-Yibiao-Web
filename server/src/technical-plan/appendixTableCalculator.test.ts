import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculateAppendixTable } from './appendixTableCalculator';

test('工程附表: 分阶段投入矩阵求和与峰值', () => {
  const table = calculateAppendixTable({
    table_id: 'labor',
    kind: 'stage_matrix',
    stages: ['基础', '主体'],
    rows: [
      { name: '钢筋工', stage_values: { 基础: 10, 主体: 30 } },
      { name: '混凝土工', stage_values: { 基础: 5, 主体: 20 } },
    ],
  });
  assert.equal(table.kind, 'stage_matrix');
  assert.deepEqual(table.totals_row, { label: '合计', stage_totals: { 基础: '15', 主体: '50' } });
  assert.deepEqual(table.summary, { row_count: 2, stage_totals: { 基础: '15', 主体: '50' }, peak_stage: '主体', peak_total: '50' });
});

test('工程附表: 数值列求和与面积长宽乘积合计', () => {
  const sum = calculateAppendixTable({
    table_id: 'machines',
    kind: 'column_sum',
    precision: 2,
    sum_columns: ['数量', '功率'],
    rows: [
      { name: '塔吊', 数量: 1, 功率: 50.5 },
      { name: '电焊机', 数量: 3, 功率: 12.25 },
      { name: '备用', 数量: '', 功率: null },
    ],
  });
  assert.deepEqual(sum.totals_row, { label: '合计', 数量: '4.00', 功率: '62.75' });

  const area = calculateAppendixTable({
    table_id: 'land',
    kind: 'area_product_sum',
    rows: [
      { name: '钢筋堆场', length: 10, width: 5, count: 2 },
      { name: '道路', area: 12.5 },
    ],
  });
  assert.deepEqual(area.totals_row, { label: '合计', total_area: '112.50' });
  assert.deepEqual(area.summary, { row_count: 2, total_area: '112.50' });
});

test('工程附表: 进度计划计算总工期并校验上限', () => {
  const table = calculateAppendixTable({
    table_id: 'schedule',
    kind: 'schedule_milestones',
    expected_total_days: 30,
    rows: [
      { name: '施工准备', start_day: 1, duration_days: 5 },
      { name: '主体施工', start_day: 6, end_day: 25 },
    ],
  });
  assert.deepEqual(table.totals_row, { label: '总工期跨度', start_day: 1, end_day: 25, total_duration_days: 25 });
  assert.throws(
    () => calculateAppendixTable({
      table_id: 'schedule',
      kind: 'schedule_milestones',
      expected_total_days: 20,
      rows: [{ name: '主体施工', start_day: 1, end_day: 25 }],
    }),
    /超出项目规定总工期/,
  );
});
