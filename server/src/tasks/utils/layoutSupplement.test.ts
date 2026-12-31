import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLayoutSupplementMessages,
  generateLayoutSupplement,
  insertMarkdownSupplement,
  locateMarkdownFigure,
  normalizeLayoutSupplementText,
} from './layoutSupplement';

const imageContent = [
  '前文段落一。',
  '',
  '前文段落二。',
  '',
  '![系统架构图](yibiao-asset://generated-images/a.png)',
  '',
  '图：系统架构图',
  '',
  '```markdown',
  '![代码示例图](yibiao-asset://generated-images/code.png)',
  '```',
  '',
  '![第二张图](yibiao-asset://generated-images/b.png)',
].join('\n');

test('locateMarkdownFigure：按图片地址/序号定位并跳过代码围栏，返回前文与图注', () => {
  const first = locateMarkdownFigure(imageContent, { image_src: 'yibiao-asset://generated-images/a.png' });
  assert.ok(first);
  assert.equal(first.imageOrdinal, 1);
  assert.equal(first.caption, '系统架构图');
  assert.match(first.precedingText, /前文段落二/);

  const second = locateMarkdownFigure(imageContent, { image_ordinal: 2 });
  assert.ok(second);
  assert.equal(second.src, 'yibiao-asset://generated-images/b.png');
  assert.equal(locateMarkdownFigure(imageContent, { image_src: 'yibiao-asset://generated-images/missing.png' }), null);
  assert.equal(locateMarkdownFigure(imageContent, { image_src: 'yibiao-asset://generated-images/code.png' }), null);
});

test('insertMarkdownSupplement：在图片块前插入过渡段并保留原正文与图注', () => {
  const location = locateMarkdownFigure(imageContent, { image_src: 'yibiao-asset://generated-images/a.png' });
  assert.ok(location);
  const next = insertMarkdownSupplement(imageContent, location, '过渡段文字补写已经完成。');
  assert.match(next, /前文段落二。\n\n过渡段文字补写已经完成。\n\n!\[系统架构图\]/);
  assert.match(next, /\n\n图：系统架构图/);
  assert.match(next, /```markdown\n!\[代码示例图\]/);
});

test('normalizeLayoutSupplementText：纯文本/单代码围栏可用，多围栏、HTML 与空输出拒绝', () => {
  assert.equal(normalizeLayoutSupplementText('第一行\n第二行'), '第一行第二行');
  assert.equal(normalizeLayoutSupplementText('```text\n补写段落。\n```'), '补写段落。');
  assert.throws(() => normalizeLayoutSupplementText('```text\n一\n```\n```text\n二\n```'), /多个代码块|未闭合|单个完整/);
  assert.throws(() => normalizeLayoutSupplementText('<p>补写</p>'), /HTML/);
  assert.throws(() => normalizeLayoutSupplementText('   '), /没有输出文字/);
});

test('buildLayoutSupplementMessages：包含全局事实、缺失处理要求、本节上下文与字数范围', () => {
  const messages = buildLayoutSupplementMessages({
    sectionTitle: '项目理解',
    chapterPath: '技术方案 > 项目理解',
    writingFocus: '聚焦工期与理解',
    precedingText: '前文段落。',
    caption: '系统架构图',
    minWords: 70,
    maxWords: 100,
    globalFactsText: '工期：180 天',
    globalFactsRequirement: '允许结合项目背景补充设定缺失信息，但严禁与全局事实设定冲突。',
  });
  assert.equal(messages.length, 3);
  assert.equal(messages[0].role, 'system');
  assert.match(messages[1].content, /工期：180 天/);
  assert.match(messages[1].content, /严禁与全局事实设定冲突/);
  assert.match(messages[2].content, /技术方案 > 项目理解/);
  assert.match(messages[2].content, /聚焦工期与理解/);
  assert.match(messages[2].content, /系统架构图/);
  assert.match(messages[2].content, /70～100 字/);
});

test('generateLayoutSupplement：超长反馈重试后接受范围内结果，过短保留最优回退', async () => {
  const inputs: Array<Record<string, any>> = [];
  let call = 0;
  const result = await generateLayoutSupplement({
    chat: async (request) => {
      inputs.push(request);
      call += 1;
      return call === 1
        ? '这段补写文字内容明显超过了规定的最大字数上限需要删减'
        : '过渡段文字补写完成';
    },
  }, {
    sectionTitle: '项目理解',
    chapterPath: '技术方案 > 项目理解',
    precedingText: '前文段落。',
    caption: '系统架构图',
    minWords: 7,
    maxWords: 10,
    globalFactsText: '工期：180 天',
  });
  assert.equal(inputs.length, 2);
  assert.ok((inputs[1].messages as any[]).some((message) => String(message.content).includes('超过上限 10 字')));
  assert.equal(result.words, 9);
  assert.equal(result.text, '过渡段文字补写完成');

  let shortCalls = 0;
  const short = await generateLayoutSupplement({
    chat: async () => {
      shortCalls += 1;
      return '短';
    },
  }, {
    sectionTitle: '项目理解',
    precedingText: '前文段落。',
    minWords: 7,
    maxWords: 10,
    globalFactsText: '工期：180 天',
  });
  assert.equal(shortCalls, 2);
  assert.equal(short.text, '短');
});
