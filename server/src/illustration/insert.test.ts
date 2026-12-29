import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFigureMarkdown, insertFigureIntoMarkdown, stripGeneratedFigures } from './insert';

const ASSET = 'yibiao-asset://generated-images/2026-12-29T03-00-00-000Z-abc.png';

test('buildFigureMarkdown 生成图片与“图：”图注段落', () => {
  assert.equal(buildFigureMarkdown({ assetUrl: ASSET, caption: '实施流程' }), `![实施流程](${ASSET})\n\n图：实施流程`);
  assert.equal(buildFigureMarkdown({ assetUrl: ASSET, caption: '图：实施流程' }), `![实施流程](${ASSET})\n\n图：实施流程`);
  assert.equal(buildFigureMarkdown({ assetUrl: ASSET, caption: '' }), `![配图](${ASSET})`);
});

test('insertFigureIntoMarkdown 插到 insertAfter 所在段落之后', () => {
  const content = ['第一段总述。', '第二段流程说明，先准备再实施。', '第三段收尾。'].join('\n\n');
  const next = insertFigureIntoMarkdown(content, { assetUrl: ASSET, caption: '实施流程', insertAfter: '第二段流程说明' });
  const paragraphs = next.split(/\n{2,}/);
  assert.equal(paragraphs[0], '第一段总述。');
  assert.equal(paragraphs[1], '第二段流程说明，先准备再实施。');
  assert.equal(paragraphs[2], `![实施流程](${ASSET})`);
  assert.equal(paragraphs[3], '图：实施流程');
  assert.equal(paragraphs[4], '第三段收尾。');
});

test('insertFigureIntoMarkdown 找不到定位片段时追加到末尾，且不插进代码块', () => {
  const content = ['第一段。', '```mermaid\nflowchart TD\n  A --> B\n```', '最后一段。'].join('\n\n');
  const appended = insertFigureIntoMarkdown(content, { assetUrl: ASSET, caption: '兜底图', insertAfter: '不存在的片段' });
  assert.ok(appended.endsWith(`![兜底图](${ASSET})\n\n图：兜底图`));

  const insideFence = insertFigureIntoMarkdown(content, { assetUrl: ASSET, caption: '代码块图', insertAfter: 'flowchart TD' });
  assert.ok(insideFence.endsWith(`![代码块图](${ASSET})\n\n图：代码块图`), '代码块内片段不应作为插入锚点');
});

test('stripGeneratedFigures 只移除生成图块与图注，保留正文其他段落', () => {
  const content = [
    '第一段总述。',
    `![旧图](${ASSET})`,
    '图：旧图',
    '第二段说明。',
    '![保留的普通图片](https://example.com/a.png)',
    '第三段收尾。',
  ].join('\n\n');
  const stripped = stripGeneratedFigures(content);
  const paragraphs = stripped.split(/\n{2,}/);
  assert.deepEqual(paragraphs, [
    '第一段总述。',
    '第二段说明。',
    '![保留的普通图片](https://example.com/a.png)',
    '第三段收尾。',
  ]);
  assert.equal(stripGeneratedFigures('没有配图的正文。'), '没有配图的正文。');
  assert.equal(stripGeneratedFigures(''), '');
});
