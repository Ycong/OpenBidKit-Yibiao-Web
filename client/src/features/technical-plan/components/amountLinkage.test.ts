import assert from 'node:assert/strict';
import test from 'node:test';
import { toChineseAmount } from '../services/amountUppercase';
import { findTotalAmountLink } from './amountLinkage';

test('金额大写: 桌面同口径转换与非法值', () => {
  assert.equal(toChineseAmount('0'), '零元整');
  assert.equal(toChineseAmount('123456'), '壹拾贰万叁仟肆佰伍拾陆元整');
  assert.equal(toChineseAmount('10005.06'), '壹万零伍元零陆分');
  assert.equal(toChineseAmount('1234.5'), '壹仟贰佰叁拾肆元伍角整');
  assert.equal(toChineseAmount('1001.01'), '壹仟零壹元零壹分');
  assert.equal(toChineseAmount('abc'), null);
});

test('总价大小写联动: 仅唯一小写/大写字段时配对', () => {
  const link = findTotalAmountLink([
    { id: 'lower', name: '投标总价（小写）', kind: 'text' },
    { id: 'upper', name: '投标总价（大写）', kind: 'text' },
    { id: 'other', name: '单价合计', kind: 'text' },
  ]);
  assert.deepEqual(link, {
    sourceId: 'lower',
    targetId: 'upper',
    sourceName: '投标总价（小写）',
    targetName: '投标总价（大写）',
  });
  assert.equal(findTotalAmountLink([
    { id: 'a', name: '投标总价（小写）' },
    { id: 'b', name: '投标总价（大写）' },
    { id: 'c', name: '投标报价（小写）' },
  ]), null);
  assert.equal(findTotalAmountLink([
    { id: 'a', name: '投标总价（小写）' },
    { id: 'b', name: '投标总价大写', kind: 'table' },
  ]), null);
});
