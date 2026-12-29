import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  calculateOriginalPlanRestoration,
  collectOutlineLeafIds,
  countMarkdownImages,
  countReadableWords,
} from './originalPlanRestoration';
import { splitOriginalPlanSegments } from '../tasks/utils/contentGenerationHelpers';

const originalMarkdown = [
  '# 第一章 项目理解',
  '我方理解采购人的建设目标，并承诺按期完成。',
  '',
  '![系统架构图](yibiao-asset://imported-images/arch.png)',
  '',
  '## 第二章 总体设计',
  '总体设计遵循安全、稳定、可扩展的原则。',
  '',
].join('\n');

const segments = [
  { id: 'P001', content: '# 第一章 项目理解\n我方理解采购人的建设目标，并承诺按期完成。' },
  { id: 'P002', content: '![系统架构图](yibiao-asset://imported-images/arch.png)' },
  { id: 'P003', content: '## 第二章 总体设计\n总体设计遵循安全、稳定、可扩展的原则。' },
];

test('countReadableWords: 忽略 Markdown 标记、图片地址与代码块后按中文/英文词计数', () => {
  assert.equal(countReadableWords('# 标题\n\n**正文** 内容 `code`\n```js\nconst hidden = 1\n```\n![图](a.png)\nhttps://example.com/a'), 7);
  assert.equal(countReadableWords(''), 0);
});

test('countMarkdownImages: 统计 Markdown / HTML 图片引用并去重', () => {
  assert.equal(countMarkdownImages('![a](x.png) ![b](x.png) <img src="y.png">'), 2);
  assert.equal(countMarkdownImages('无图片'), 0);
});

test('calculateOriginalPlanRestoration: 只统计已还原且属于当前目录的原文段，重复引用去重', () => {
  const stats = calculateOriginalPlanRestoration({
    originalMarkdown,
    sourceHash: 'source-hash',
    segments,
    nodeIds: ['1.1', '1.2', '1.3'],
    plans: {
      '1.1': { plan: { original_material: { restored: true, source_ids: ['P001', 'P002'] } } },
      '1.2': { plan: { original_material: { restored: true, source_ids: ['P002'] } } },
      '1.3': { plan: { original_material: { restored: false, source_ids: ['P003'] } } },
      '9.9': { plan: { original_material: { restored: true, source_ids: ['P003'] } } },
    },
  });

  assert.equal(stats.source_hash, 'source-hash');
  assert.equal(stats.total_segments, 3);
  assert.equal(stats.restored_segments, 2);
  assert.equal(stats.total_images, 1);
  assert.equal(stats.restored_images, 1);
  assert.equal(stats.total_words, countReadableWords(originalMarkdown));
  assert.equal(stats.restored_words, countReadableWords(`${segments[0].content}\n${segments[1].content}`));
  assert.ok(stats.rate !== null && stats.rate > 0 && stats.rate < 100);
});

test('calculateOriginalPlanRestoration: 支持 Map 计划、缺失原文段时忽略，原文为空时还原率为 null', () => {
  const plans = new Map([
    ['1.1', { plan: { original_material: { restored: true, source_ids: ['P404', 'P001'] } } }],
  ]);
  const stats = calculateOriginalPlanRestoration({ originalMarkdown, segments, plans });
  assert.equal(stats.restored_segments, 1);
  assert.equal(stats.restored_words, countReadableWords(segments[0].content));

  const empty = calculateOriginalPlanRestoration({ originalMarkdown: '', segments: [], plans: {} });
  assert.equal(empty.rate, null);
  assert.equal(empty.total_words, 0);
  assert.equal(empty.total_segments, 0);
});

test('collectOutlineLeafIds: 只收集叶子节点并保留层级顺序', () => {
  assert.deepEqual(collectOutlineLeafIds([
    { id: '1', children: [{ id: '1.1' }, { id: '1.2' }] },
    { id: '2' },
    { id: '3', children: [] },
  ]), ['1.1', '1.2', '2', '3']);
});

test('calculateOriginalPlanRestoration: 与 splitOriginalPlanSegments 产出的原文段兼容', () => {
  const splitSegments = splitOriginalPlanSegments(originalMarkdown);
  assert.ok(splitSegments.length >= 2);
  const stats = calculateOriginalPlanRestoration({
    originalMarkdown,
    sourceHash: 'source-hash',
    segments: splitSegments,
    nodeIds: ['1.1', '1.2'],
    plans: {
      '1.1': { plan: { original_material: { restored: true, source_ids: [splitSegments[0].id] } } },
      '1.2': { plan: { original_material: { restored: false, source_ids: [splitSegments[1].id] } } },
    },
  });
  assert.equal(stats.total_segments, splitSegments.length);
  assert.equal(stats.restored_segments, 1);
  assert.equal(stats.restored_words, countReadableWords(splitSegments[0].content));
});
