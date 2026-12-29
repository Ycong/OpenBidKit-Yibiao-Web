import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeFormatOutlineResponse } from './formatOutlineGeneration';

test('normalizeFormatOutlineResponse: 叶子补 content_mode、父节点不填、重编号并保留 source', () => {
  const normalized = normalizeFormatOutlineResponse({
    basis: 'format-template',
    outline: [
      {
        title: '第一章 投标函',
        description: '投标函',
        content_mode: 'bid-letter',
        source: { source: 'tender-01.docx', start: 3, end: 9 },
      },
      {
        title: '技术方案',
        children: [
          { title: '总体设计', description: '设计', content_mode: 'ai-generate' },
          { title: '实施计划' },
        ],
      },
      { title: '中标后服务', content_mode: 'manual-fill', post_award: true },
    ],
  });
  assert.equal(normalized.basis, 'format-template');
  assert.equal(normalized.outline.length, 3);
  const first = normalized.outline[0];
  assert.equal(first.id, '1');
  assert.equal(first.contentMode, 'bid-letter');
  assert.deepEqual(first.source, { source: 'tender-01.docx', start: 3, end: 9 });
  const technical = normalized.outline[1];
  assert.equal(technical.id, '2');
  assert.equal(technical.contentMode, undefined);
  assert.equal(technical.children?.length, 2);
  assert.equal(technical.children?.[0].id, '2.1');
  assert.equal(technical.children?.[1].contentMode, 'ai-generate');
  assert.equal(normalized.outline[2].post_award, true);
});

test('normalizeFormatOutlineResponse: standalone-business 默认内容模式为 template-fill', () => {
  const normalized = normalizeFormatOutlineResponse({
    basis: 'response-requirements',
    outline: [
      { title: '营业执照' },
      { title: '分项报价表', content_mode: 'itemized-pricing' },
    ],
  }, 'template-fill');
  assert.equal(normalized.outline[0].contentMode, 'template-fill');
  assert.equal(normalized.outline[1].contentMode, 'itemized-pricing');
});

test('normalizeFormatOutlineResponse: 非法 source 被丢弃，空标题节点被过滤', () => {
  const normalized = normalizeFormatOutlineResponse({
    outline: [
      { title: '  ' },
      { title: '## 投标函', content_mode: 'bid-letter', source: { start: 'x', end: 2 } },
    ],
  });
  assert.equal(normalized.outline.length, 1);
  assert.equal(normalized.outline[0].title, '投标函');
  assert.equal(normalized.outline[0].source, undefined);
});
