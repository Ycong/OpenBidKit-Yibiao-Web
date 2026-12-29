import assert from 'node:assert/strict';
import test from 'node:test';

import { getAppMenuItems } from './menuConfig';

function flattenMenuItems() {
  return getAppMenuItems(false).flatMap((item) => [item, ...(item.children ?? [])]);
}

test('资源下载模块不再出现在主菜单或子菜单中', () => {
  const ids = flattenMenuItems().map((item) => item.id) as string[];
  assert.equal(ids.includes('resources'), false);
});

test('商务标入口为可用的投标计算器（不再显示开发中占位）', () => {
  const businessBid = flattenMenuItems().find((item) => item.id === 'business-bid');

  assert.ok(businessBid);
  assert.equal(businessBid.label, '投标计算器');
  assert.equal(businessBid.description, '工程量清单精确计价、分项报价汇总、总价大写与工程附表核算');
  assert.equal(businessBid.notice, undefined);
});
