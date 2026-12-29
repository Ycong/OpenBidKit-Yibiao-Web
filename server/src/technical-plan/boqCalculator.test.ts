import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculateBoq, calculatePriceSchedule, normalizeUploadedTotal, toChineseAmount } from './boqCalculator';

test('投标计算器: 人民币大写金额换算（小数、零、万亿分组）', () => {
  assert.equal(toChineseAmount('0'), '零元整');
  assert.equal(toChineseAmount('1000'), '壹仟元整');
  assert.equal(toChineseAmount('1090.00'), '壹仟零玖拾元整');
  assert.equal(toChineseAmount('1234.56'), '壹仟贰佰叁拾肆元伍角陆分');
  assert.equal(toChineseAmount('10001.05'), '壹万零壹元零伍分');
  assert.equal(toChineseAmount('123456789.01'), '壹亿贰仟叁佰肆拾伍万陆仟柒佰捌拾玖元零壹分');
  assert.equal(toChineseAmount(1000), '壹拾元整');
  assert.equal(toChineseAmount('abc'), null);
});

test('投标计算器: 建设工程清单计价按整数分汇总并输出大写与限价校验', () => {
  const result = calculateBoq({
    project_name: '测试工程',
    tax_rate: 0.09,
    sub_items: [
      { code: '010101001', name: '平整场地', unit: 'm2', quantity: 10, unit_price_yuan: 100 },
      { code: '010101002', name: '挖一般土方', unit: 'm3', quantity: 2, unit_price_yuan: 50.25 },
    ],
    lump_measure_items: [{ name: '安全文明施工费', amount_yuan: 50.25 }],
    other_items: [{ category: '暂列金额', name: '暂列金额', amount_yuan: 20 }],
    regulatory_fee_items: [{ name: '规费', amount_yuan: 10 }],
  });
  const summary = result.summary as Record<string, unknown>;
  assert.equal(summary.sub_total, '1100.50');
  assert.equal(summary.lump_measure_total, '50.25');
  assert.equal(summary.other_total, '20.00');
  assert.equal(summary.regulatory_fee_total, '10.00');
  assert.equal(summary.pre_tax_total, '1180.75');
  assert.equal(summary.tax_amount, '106.27');
  assert.equal(summary.bid_total, '1287.02');
  assert.equal(summary.bid_total_uppercase, '壹仟贰佰捌拾柒元零贰分');

  assert.throws(
    () => calculateBoq({
      project_name: '限价工程',
      max_bid_limit_yuan: 1000,
      tax_rate: 0.09,
      sub_items: [{ code: 'A', name: '项目', unit: '项', quantity: 1, unit_price_yuan: 1200 }],
    }),
    (error: Error & { code?: string; details?: Record<string, unknown> }) => {
      assert.equal(error.code, 'BOQ_EXCEEDS_MAX_BID_LIMIT');
      assert.equal(error.details?.bid_total, '1308.00');
      assert.equal(error.details?.max_bid_limit, '1000.00');
      return true;
    },
  );
});

test('投标计算器: 综合单价构成尾差自动平差到管理费和利润', () => {
  const result = calculateBoq({
    project_name: '尾差工程',
    tax_rate: 0.09,
    sub_items: [{
      code: 'A', name: '项目', unit: '项', quantity: 1, unit_price_yuan: 100,
      cost_breakdown: { labor: 20, material: 30, machinery: 10, management_and_profit: 39.99 },
    }],
  });
  const subItems = result.sub_items as Array<Record<string, unknown>>;
  assert.deepEqual(subItems[0].cost_breakdown, {
    labor: '20.00', material: '30.00', machinery: '10.00', management_and_profit: '40.00',
  });
});

test('投标计算器: 分项报价按采购数量和周期倍数精确计算', () => {
  const result = calculatePriceSchedule({
    project_name: '货物采购',
    max_bid_limit_yuan: 200,
    items: [
      { name: '设备A', unit: '台', quantity: 2, period_multiplier: 3, unit_price_yuan: 10.5, category: '设备' },
      { name: '服务B', unit: '年', quantity: 1, period_multiplier: 2, unit_price_yuan: 10.25, category: '服务' },
    ],
  });
  const summary = result.summary as Record<string, unknown>;
  assert.equal(summary.bid_total, '83.50');
  assert.equal(summary.bid_total_uppercase, '捌拾叁元伍角整');
  const items = result.items as Array<Record<string, unknown>>;
  assert.equal(items[0].line_total, '63.00');
  assert.equal(items[1].line_total, '20.50');
  assert.equal((result.category_subtotals as Array<Record<string, unknown>>).length, 2);
});

test('投标计算器: 已上传总价标准化与超限报错', () => {
  assert.deepEqual(normalizeUploadedTotal({ total_amount_yuan: '1234.5' }), {
    total_amount_yuan: '1234.50',
    total_amount_cents: 123450,
    total_amount_uppercase: '壹仟贰佰叁拾肆元伍角整',
    max_bid_limit_yuan: null,
    within_limit: true,
  });
  assert.throws(() => normalizeUploadedTotal({ total_amount_yuan: 1200, max_bid_limit_yuan: 1000 }), /超出/);
  assert.throws(() => normalizeUploadedTotal({ total_amount_yuan: -1 }), /非负数字/);
});
