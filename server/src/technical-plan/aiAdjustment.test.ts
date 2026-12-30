// P0-4 目录/全局事实 AI 调整：结构校验、id 分配、标题清理与失败回滚（不写库）。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { GlobalFactGroupState, OutlineData } from './store';
import {
  buildOutlineAdjustmentMessages,
  cleanAdjustedTitle,
  normalizeAdjustedOutline,
} from './outlineAdjustment';
import {
  buildGlobalFactsAdjustmentMessages,
  normalizeAdjustedGlobalFacts,
} from './globalFactsAdjustment';

const currentOutline: OutlineData = {
  outline: [
    { id: '1', title: '第一章 项目概述', description: '项目概述', contentMode: 'ai-generate' },
    { id: '2', title: '技术方案', children: [{ id: '2.1', title: '方案设计', contentMode: 'ai-generate' }] },
  ],
  project_name: '示例项目',
  project_overview: '示例概述',
};

test('目录调整：保留已有 id、分配新 id、清理标题并统计增删改', () => {
  const result = normalizeAdjustedOutline(currentOutline, {
    summary: '补充了项目背景与建设目标，删除技术方案章节',
    outline: [
      {
        id: '1',
        title: '1. 项目概述',
        description: '更新后的概述',
        children: [
          { id: null, title: '一、项目背景' },
          { id: null, title: '1.2 建设目标' },
        ],
      },
      { id: null, title: '新增章节' },
    ],
  });
  const roots = result.outlineData.outline;
  assert.equal(roots.length, 2);
  assert.equal(roots[0].id, '1');
  assert.equal(roots[0].title, '项目概述');
  assert.equal(roots[0].description, '更新后的概述');
  // 原有 contentMode 保留
  assert.equal(roots[0].contentMode, 'ai-generate');
  const children = roots[0].children || [];
  assert.deepEqual(children.map((child) => child.id), ['1.1', '1.2']);
  assert.equal(children[0].title, '项目背景');
  assert.equal(children[1].title, '建设目标');
  // 新叶子默认 ai-generate，description 缺省用 title
  assert.equal(children[1].contentMode, 'ai-generate');
  assert.equal(children[1].description, '建设目标');
  // 新根节点分配未使用的根序号（现有根 id 1、2 已占用）
  assert.equal(roots[1].id, '3');
  assert.equal(roots[1].title, '新增章节');
  assert.equal(result.outlineData.project_name, '示例项目');
  assert.equal(result.summary, '补充了项目背景与建设目标，删除技术方案章节');
  assert.deepEqual(result.stats, { beforeNodes: 3, afterNodes: 4, added: 3, removed: 2, renamed: 1 });
});

test('目录调整：标题清理不误伤正常纯标题', () => {
  assert.equal(cleanAdjustedTitle('## 1.2 建设目标'), '建设目标');
  assert.equal(cleanAdjustedTitle('第一章 项目概述'), '项目概述');
  assert.equal(cleanAdjustedTitle('（一）实施计划'), '实施计划');
  assert.equal(cleanAdjustedTitle('2024年度计划'), '2024年度计划');
  assert.equal(cleanAdjustedTitle('  应急预案  '), '应急预案');
});

test('目录调整：结构非法时抛错（未知 id / 重复 id / 空目录 / 超深层级 / 空标题 / 非法 JSON）', () => {
  assert.throws(() => normalizeAdjustedOutline(currentOutline, { outline: [] }), /不能为空/);
  assert.throws(
    () => normalizeAdjustedOutline(currentOutline, { outline: [{ id: '999', title: '未知节点' }] }),
    /未知节点 id/,
  );
  assert.throws(
    () => normalizeAdjustedOutline(currentOutline, { outline: [{ id: '1', title: 'A' }, { id: '1', title: 'B' }] }),
    /重复节点 id/,
  );
  assert.throws(
    () => normalizeAdjustedOutline(currentOutline, { outline: [{ id: '1', title: '   ' }] }),
    /缺少有效标题/,
  );
  assert.throws(() => normalizeAdjustedOutline(currentOutline, '不是 JSON'), /不是有效 JSON/);
  assert.throws(() => normalizeAdjustedOutline(currentOutline, { foo: 1 }), /缺少 outline 数组/);

  // 7 层目录（当前数据本身 7 层，AI 原样返回）必须被拒绝
  let deep: Record<string, unknown> = { id: '1.1.1.1.1.1.1', title: '第七层' };
  const ids = ['1.1.1.1.1.1', '1.1.1.1.1', '1.1.1.1', '1.1.1', '1.1', '1'];
  let parent = deep;
  for (const id of ids) {
    parent = { id, title: id, children: [parent] };
  }
  const deepCurrent: OutlineData = { outline: [parent as never] };
  assert.throws(
    () => normalizeAdjustedOutline(deepCurrent, { outline: [parent] }),
    /超过 6 级/,
  );
});

test('目录调整：提示词包含当前目录、调整要求与严格 id 规则', () => {
  const messages = buildOutlineAdjustmentMessages(currentOutline, '把第三章拆分为实施与运维两章');
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /id 必须为 null/);
  assert.match(messages[0].content, /最多 6 级/);
  const user = messages[1].content;
  assert.match(user, /把第三章拆分为实施与运维两章/);
  assert.match(user, /"id": "2\.1"/);
});

const currentFacts: GlobalFactGroupState[] = [
  { id: 'g1', title: '公司概况', content: 'A', updated_at: '2026-01-01T00:00:00.000Z' },
  { id: 'g2', title: '人员配置', content: 'B', updated_at: '2026-01-01T00:00:00.000Z' },
];

test('全局事实调整：保留 id、新增分组生成 id 并统计增删改', () => {
  const result = normalizeAdjustedGlobalFacts(currentFacts, {
    summary: '更新公司概况并新增一条事实',
    groups: [
      { id: 'g1', title: '公司概况', content: 'A2' },
      { id: null, title: '新增事实', content: 'C' },
    ],
  });
  assert.equal(result.globalFacts.length, 2);
  assert.equal(result.globalFacts[0].id, 'g1');
  assert.equal(result.globalFacts[0].content, 'A2');
  assert.notEqual(result.globalFacts[0].updated_at, '2026-01-01T00:00:00.000Z');
  assert.equal(result.globalFacts[1].title, '新增事实');
  assert.ok(result.globalFacts[1].id);
  assert.equal(result.summary, '更新公司概况并新增一条事实');
  assert.deepEqual(result.stats, { beforeGroups: 2, afterGroups: 2, added: 1, removed: 1, modified: 1 });
});

test('全局事实调整：重复 id 自动去重；空分组/空标题/空内容/非法 JSON 抛错', () => {
  const dedup = normalizeAdjustedGlobalFacts(currentFacts, {
    groups: [
      { id: 'g1', title: 'A', content: 'a' },
      { id: 'g1', title: 'B', content: 'b' },
    ],
  });
  assert.deepEqual(dedup.globalFacts.map((group) => group.id), ['g1', 'g1_2']);

  assert.throws(() => normalizeAdjustedGlobalFacts(currentFacts, { groups: [] }), /不能为空/);
  assert.throws(
    () => normalizeAdjustedGlobalFacts(currentFacts, { groups: [{ id: 'g1', title: '', content: 'x' }] }),
    /缺少标题/,
  );
  assert.throws(
    () => normalizeAdjustedGlobalFacts(currentFacts, { groups: [{ id: 'g1', title: 't', content: '' }] }),
    /缺少内容/,
  );
  assert.throws(() => normalizeAdjustedGlobalFacts(currentFacts, '不是 JSON'), /不是有效 JSON/);
  assert.throws(() => normalizeAdjustedGlobalFacts(currentFacts, { foo: 1 }), /缺少 groups 数组/);
});

test('全局事实调整：提示词包含当前分组、调整要求与禁止编造规则', () => {
  const messages = buildGlobalFactsAdjustmentMessages(currentFacts, '把运维响应时间统一改为 15 分钟');
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /不要编造/);
  const user = messages[1].content;
  assert.match(user, /把运维响应时间统一改为 15 分钟/);
  assert.match(user, /"id": "g2"/);
  assert.match(user, /"title": "人员配置"/);
});
