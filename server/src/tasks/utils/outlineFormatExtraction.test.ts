import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectFormatSources,
  collectTemplateItems,
  filterOutlineByModeV2,
  validateAttachedNodeSources,
  validateFormatOutline,
  verifyFormatEntryTitle,
} from './outlineFormatExtraction';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';

function structure(): any {
  return {
    files: [],
    multipleSources: false,
    units: new Map([
      ['a.docx', {
        kind: 'blocks',
        min: 0,
        end: 100,
        entries: [
          { position: 1, text: '投标函' },
          { position: 2, text: '投标函正文' },
          { position: 3, text: '施工组织设计' },
          { position: 4, text: '拟投入本工程的主要施工设备表' },
          { position: 10, text: '附件二 其他资料' },
        ],
      }],
    ]),
  };
}

test('filterOutlineByModeV2: 保留稳定 UUID，只更新 number；剔除 post_award 并按成册范围裁剪', () => {
  const filtered = filterOutlineByModeV2([
    {
      id: UUID_A,
      title: '投标函',
      description: '投标函',
      content_mode: 'template-fill',
      post_award: true,
      children: [],
    },
    {
      id: UUID_B,
      title: '技术方案',
      description: '技术方案',
      children: [
        { id: UUID_C, title: '总体方案', description: '总体方案', content_mode: 'ai-generate' },
        { id: '44444444-4444-4444-8444-444444444444', title: '设备表', description: '设备表', content_mode: 'engineering-appendix' },
      ],
    },
  ], 'standalone-technical');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, UUID_B);
  assert.equal(filtered[0].number, '1');
  assert.equal(filtered[0].children?.length, 2);
  assert.equal(filtered[0].children?.[0].id, UUID_C);
  assert.equal((filtered[0].children?.[0] as any).number, '1.1');
  assert.equal((filtered[0].children?.[1] as any).number, '1.2');
});

test('filterOutlineByModeV2: response-file 保留全部非 post_award 叶子且不重写 ID', () => {
  const filtered = filterOutlineByModeV2([
    { id: UUID_A, title: '投标函', description: '', content_mode: 'template-fill' },
    { id: UUID_B, title: '技术方案', description: '', content_mode: 'ai-generate' },
  ], 'response-file');
  assert.deepEqual(filtered.map((item) => item.id), [UUID_A, UUID_B]);
  assert.deepEqual(filtered.map((item) => item.number), ['1', '2']);
});

test('collectFormatSources 收集全部节点的 source（按稳定 ID）', () => {
  const map = collectFormatSources([
    { id: UUID_A, source: { start: 1, end: 2 }, children: [{ id: UUID_B, source: { start: 3, end: 5 } }] },
  ]);
  assert.deepEqual(map, {
    [UUID_A]: { start: 1, end: 2 },
    [UUID_B]: { start: 3, end: 5 },
  });
});

test('collectTemplateItems 过滤 HTML 正文/目录/纯 Markdown 来源并按自动填写分类保留', () => {
  const items = collectTemplateItems([
    { id: UUID_A, title: '投标函', description: '', content_mode: 'template-fill', source: { source: 'a.docx', start: 1, end: 2 } },
    { id: UUID_B, title: '评分应答', description: '', content_mode: 'rule-page', rule_basis: 'both', source: { source: 'a.docx', start: 2, end: 3 } },
    { id: UUID_C, title: '人工附件', description: '', content_mode: 'manual-fill', source: { source: 'a.docx', start: 3, end: 4 } },
    { id: '44444444-4444-4444-8444-444444444444', title: '技术方案', description: '', content_mode: 'ai-generate', source: { source: 'a.docx', start: 4, end: 5 } },
    { id: '55555555-5555-4555-8555-555555555555', title: '报价清单', description: '', content_mode: 'priced-boq', source: { source: 'a.docx', start: 5, end: 6 } },
    { id: '66666666-6666-4666-8666-666666666666', title: '目录', description: '', content_mode: 'directory-generate', source: { source: 'a.docx', start: 6, end: 7 } },
    { id: '77777777-7777-4777-8777-777777777777', title: 'PDF章节', description: '', content_mode: 'template-fill', source: { source: '招标原文（带行号）.md', start: 8, end: 9 } },
    { id: '88888888-8888-4888-8888-888888888888', title: '人工无源', description: '', content_mode: 'manual-fill' },
  ]);
  assert.deepEqual(items.map((item) => item.title), ['投标函', '评分应答', '人工附件']);
  assert.equal(items[0].auto_fill, true);
  assert.equal(items[1].rule_page, true);
  assert.equal(items[1].ruleBasis, 'both');
  assert.equal(items[2].auto_fill, false);
  assert.equal(items[0].source?.start, 1);
});

test('validateFormatOutline 校验 format_scope 与节点 source，接受合法的格式章节目录', () => {
  const generated = {
    basis: 'format-template',
    format_scope: [{ source: 'a.docx', start: 1, end: 10 }],
    outline: [
      {
        id: UUID_A,
        title: '投标函',
        description: '投标函',
        content_mode: 'template-fill',
        source: { source: 'a.docx', start: 1, end: 3 },
      },
      {
        id: UUID_B,
        title: '施工组织设计',
        description: '施工组织设计',
        source: { source: 'a.docx', start: 3, end: 10 },
        children: [
          {
            id: UUID_C,
            title: '施工组织设计',
            description: '正文',
            content_mode: 'ai-generate',
            source: { source: 'a.docx', start: 3, end: 4 },
          },
          {
            id: '44444444-4444-4444-8444-444444444444',
            title: '拟投入本工程的主要施工设备表',
            description: '设备表',
            content_mode: 'engineering-appendix',
            source: { source: 'a.docx', start: 4, end: 10 },
          },
        ],
      },
    ],
  };
  assert.deepEqual(validateFormatOutline(generated, structure(), 'outline.json'), []);

  const bad = {
    ...generated,
    format_scope: [{ source: 'a.docx', start: 1, end: 5 }],
    outline: [{ ...generated.outline[0], source: { source: 'a.docx', start: 1, end: 8 } }],
  };
  const issues = validateFormatOutline(bad, structure(), 'outline.json');
  assert.ok(issues.some((issue) => /超出格式章节的范围/.test(issue.message)));
});

test('validateFormatOutline 拦截响应文件要求模式下的 children/source/post_award', () => {
  const issues = validateFormatOutline({
    basis: 'response-requirements',
    format_scope: null,
    outline: [{ id: UUID_A, title: '技术方案', description: '', content_mode: 'ai-generate', source: { start: 1, end: 2 } }],
  }, structure(), 'outline.json');
  assert.ok(issues.some((issue) => /不得填写 children、source 或 post_award/.test(issue.message)));
  const scopeIssues = validateFormatOutline({
    basis: 'response-requirements',
    format_scope: [{ start: 1, end: 2 }],
    outline: [],
  }, structure(), 'outline.json');
  assert.ok(scopeIssues.some((issue) => /format_scope 必须为 null/.test(issue.message)));
});

test('validateAttachedNodeSources 与 verifyFormatEntryTitle 核对标题与位置', () => {
  assert.equal(verifyFormatEntryTitle('投标函', [{ position: 1, text: '投标函' }], 1), null);
  assert.match(verifyFormatEntryTitle('完全无关标题', [{ position: 1, text: '投标函' }], 1, false) || '', /与位置 1 起的原文不符/);
  const valid = validateAttachedNodeSources([
    { id: UUID_A, title: '施工组织设计', content_mode: 'ai-generate', source: { start: 3, end: 4 } },
  ], structure(), 'outline.json');
  assert.deepEqual(valid, []);
  const invalid = validateAttachedNodeSources([
    { id: UUID_A, title: '施工组织设计', content_mode: 'ai-generate', source: { start: 3, end: 200 } },
  ], structure(), 'outline.json');
  assert.ok(invalid.some((issue) => /超出原文范围/.test(issue.message)));
});
