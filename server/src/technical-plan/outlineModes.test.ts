import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildOutlineModeInstruction,
  filterOutlineByMode,
  normalizeOutlineContentModeValue,
  normalizeOutlineMode,
} from './outlineModes';

const sampleOutline = [
  {
    id: '1',
    title: '投标函',
    contentMode: 'bid-letter',
    children: [
      { id: '1.1', title: '投标函正文', contentMode: 'bid-letter' },
    ],
  },
  {
    id: '2',
    title: '技术方案',
    children: [
      { id: '2.1', title: '总体设计', contentMode: 'ai-generate' },
      { id: '2.2', title: '施工进度表', contentMode: 'engineering-appendix' },
      { id: '2.3', title: '分项报价表', contentMode: 'itemized-pricing' },
    ],
  },
  {
    id: '3',
    title: '中标后服务承诺',
    post_award: true,
    contentMode: 'manual-fill',
  },
];

test('filterOutlineByMode: aligned 原样重编号不裁剪', () => {
  const result = filterOutlineByMode(sampleOutline, 'aligned');
  assert.equal(result.length, 3);
  assert.equal(result[2].post_award, true);
});

test('filterOutlineByMode: response-file 保留全部非 post_award 叶子', () => {
  const result = filterOutlineByMode(sampleOutline, 'response-file');
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((item) => item.id), ['1', '2']);
  assert.equal(result[1].children?.length, 3);
});

test('filterOutlineByMode: standalone-technical 只保留技术正文与工程附表叶子', () => {
  const result = filterOutlineByMode(sampleOutline, 'standalone-technical');
  assert.equal(result.length, 1);
  assert.equal(result[0].title, '技术方案');
  assert.deepEqual(result[0].children?.map((item) => item.title), ['总体设计', '施工进度表']);
  assert.deepEqual(result[0].children?.map((item) => item.id), ['1.1', '1.2']);
});

test('filterOutlineByMode: standalone-business 只保留商务类叶子并剔除空父节点', () => {
  const result = filterOutlineByMode(sampleOutline, 'standalone-business');
  assert.equal(result.length, 2);
  assert.equal(result[0].title, '投标函');
  assert.equal(result[1].title, '技术方案');
  assert.deepEqual(result[1].children?.map((item) => item.title), ['分项报价表']);
  assert.equal(result[1].children?.[0].id, '2.1');
});

test('filterOutlineByMode: 支持 content_mode 蛇形字段', () => {
  const result = filterOutlineByMode([
    { id: '1', title: 'A', content_mode: 'ai-generate' },
    { id: '2', title: 'B', content_mode: 'template-fill' },
  ], 'standalone-technical');
  assert.deepEqual(result.map((item) => item.title), ['A']);
});

test('normalizeOutlineContentModeValue: 已知分类（含 unclassified 占位）保留，未知回落 ai-generate', () => {
  assert.equal(normalizeOutlineContentModeValue('priced-boq'), 'priced-boq');
  assert.equal(normalizeOutlineContentModeValue('rule-page'), 'rule-page');
  assert.equal(normalizeOutlineContentModeValue('unclassified'), 'unclassified');
  assert.equal(normalizeOutlineContentModeValue('unknown-mode'), 'ai-generate');
  assert.equal(normalizeOutlineContentModeValue(''), 'ai-generate');
});

test('normalizeOutlineMode: 非法值回落指定默认', () => {
  assert.equal(normalizeOutlineMode('response-file'), 'response-file');
  assert.equal(normalizeOutlineMode('bogus'), 'aligned');
  assert.equal(normalizeOutlineMode(undefined, 'standalone-business'), 'standalone-business');
});

test('buildOutlineModeInstruction: aligned 为空串，其余模式给出约束', () => {
  assert.equal(buildOutlineModeInstruction('aligned'), '');
  assert.match(buildOutlineModeInstruction('standalone-technical'), /技术文件独立成册/);
  assert.match(buildOutlineModeInstruction('standalone-business'), /商务标独立成册/);
  assert.match(buildOutlineModeInstruction('response-file'), /完整投标文件/);
});
