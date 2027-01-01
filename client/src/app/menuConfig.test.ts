import assert from 'node:assert/strict';
import test from 'node:test';

import { getAppMenuItems } from './menuConfig';
import { canAccessSection } from '../shared/permissions';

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

test('服务与资源模块提供公告、更新日志、精选资源与插件说明入口', () => {
  const serviceCenter = getAppMenuItems(false).find((item) => item.id === 'service-center');

  assert.ok(serviceCenter);
  assert.equal(serviceCenter.label, '服务与资源');
  assert.deepEqual(
    (serviceCenter.children ?? []).map((item) => item.id),
    ['notices', 'changelogs', 'featured-resources', 'plugin-guide'],
  );
});

test('服务与资源入口对所有登录用户开放，不占用可授予模块', () => {
  for (const section of ['service-center', 'notices', 'changelogs', 'featured-resources', 'plugin-guide'] as const) {
    assert.equal(canAccessSection('user', [], section), true);
  }
});

test('使用文档与问题FAQ已从菜单移除', () => {
  const ids = flattenMenuItems().map((item) => item.id) as string[];
  for (const removed of ['docs', 'docs-usage', 'docs-config', 'faq']) {
    assert.equal(ids.includes(removed), false);
  }
});

test('历史用户配置中的 docs/faq 模块不再授予任何入口权限', () => {
  assert.equal(canAccessSection('user', ['docs', 'faq'], 'dashboard'), true);
  const ids = flattenMenuItems().map((item) => item.id) as string[];
  assert.equal(ids.some((id) => id === 'docs' || id === 'faq'), false);
});
