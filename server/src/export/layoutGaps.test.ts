import assert from 'node:assert/strict';
import test from 'node:test';
import type { WordLayoutMeasurer } from '../openxml/wordLayout';
import { analyzeLayoutGaps, measureDocxLayoutGaps, type LayoutPage, type LayoutParagraph, type WordLayoutJson } from './layoutGaps';

function normalParagraph(id: string, y: number, lineCount = 2, overrides: Partial<LayoutParagraph> = {}): LayoutParagraph {
  const lines = Array.from({ length: lineCount }, (_, index) => ({
    box: { x: 0, y: y + index * 20, width: 460, height: 20 },
    spans: [{ text: '这是正文内容用于估算每行字数' }],
  }));
  return {
    kind: 'paragraph',
    paragraphId: id,
    box: { x: 0, y, width: 460, height: lineCount * 20 },
    lines,
    styleId: 'Normal',
    ...overrides,
  };
}

function layoutWith(nextFragment: LayoutParagraph, lastBottom = 200): WordLayoutJson {
  const page1: LayoutPage = {
    index: 0,
    contentBox: { x: 0, y: 0, width: 500, height: 700 },
    fragments: [
      normalParagraph('p1', 60, 4),
      normalParagraph('p2', Math.max(140, lastBottom - 40), 2),
    ],
  };
  const page2: LayoutPage = {
    index: 1,
    contentBox: { x: 0, y: 0, width: 500, height: 700 },
    fragments: [nextFragment],
  };
  return { pages: [page1, page2] } as WordLayoutJson;
}

test('analyzeLayoutGaps：检出页尾大留白，估算可补字数与上下文', () => {
  const layout = layoutWith(normalParagraph('next', 40, 2));
  const gaps = analyzeLayoutGaps(layout);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].page, 1);
  assert.equal(gaps[0].column, 1);
  assert.ok(gaps[0].gap_cm > 12);
  assert.ok(gaps[0].suggested_words > 100);
  assert.equal(gaps[0].preceding_text, '这是正文内容用于估算每行字数这是正文内容用于估算每行字数');
  assert.match(gaps[0].next_text, /这是正文内容/);
  assert.equal(gaps[0].paragraph_id, 'next');
});

test('analyzeLayoutGaps：英文按词计字数，不把字母数量当字数', () => {
  const first = normalParagraph('en-1', 60, 4, { styleId: undefined });
  const second = normalParagraph('en-2', 160, 2, { styleId: undefined });
  for (const line of [...(first.lines || []), ...(second.lines || [])]) {
    line.spans = [{ text: 'API gateway handles requests' }];
  }
  const layout: WordLayoutJson = {
    pages: [
      { index: 0, contentBox: { x: 0, y: 0, width: 500, height: 700 }, fragments: [first, second] },
      { index: 1, contentBox: { x: 0, y: 0, width: 500, height: 700 }, fragments: [normalParagraph('next', 40, 2)] },
    ],
  } as WordLayoutJson;
  const gaps = analyzeLayoutGaps(layout);
  assert.equal(gaps.length, 1);
  // 每行 4 个英文词，共 24 个完整行位置，按桌面口径应为 96 字（不是按字母数放大）。
  assert.equal(gaps[0].suggested_words, 96);
});

test('analyzeLayoutGaps：只采样同宽正文段，排除窄幅段与单行短段', () => {
  const narrowLayout: WordLayoutJson = {
    pages: [
      {
        index: 0,
        contentBox: { x: 0, y: 0, width: 500, height: 700 },
        fragments: [
          normalParagraph('heading', 60, 2, { styleId: 'Heading1' }),
          normalParagraph('narrow', 110, 3, { box: { x: 0, y: 110, width: 120, height: 60 } }),
        ],
      },
      { index: 1, contentBox: { x: 0, y: 0, width: 500, height: 700 }, fragments: [normalParagraph('next', 40, 2)] },
    ],
  } as WordLayoutJson;
  assert.deepEqual(analyzeLayoutGaps(narrowLayout), []);

  const singleLineLayout: WordLayoutJson = {
    pages: [
      {
        index: 0,
        contentBox: { x: 0, y: 0, width: 500, height: 700 },
        fragments: [normalParagraph('one', 60, 1), normalParagraph('two', 100, 1)],
      },
      { index: 1, contentBox: { x: 0, y: 0, width: 500, height: 700 }, fragments: [normalParagraph('next', 40, 2)] },
    ],
  } as WordLayoutJson;
  assert.deepEqual(analyzeLayoutGaps(singleLineLayout), []);
});

test('analyzeLayoutGaps：跳过章节标题、显式分页、续片与小留白', () => {
  // 下一章标题不补写
  assert.deepEqual(analyzeLayoutGaps(layoutWith(normalParagraph('next', 40, 2, { styleId: 'Heading1' }))), []);
  // outlineLevel 标题不补写
  assert.deepEqual(analyzeLayoutGaps(layoutWith(normalParagraph('next', 40, 2, { outlineLevel: 0 }))), []);
  // 显式分页不补写
  assert.deepEqual(analyzeLayoutGaps(layoutWith(normalParagraph('next', 40, 2, {
    props: [{ localName: 'pageBreakBefore' }],
  }))), []);
  // 跨页续片不补写
  assert.deepEqual(analyzeLayoutGaps(layoutWith(normalParagraph('next', 40, 2, { fragmentIndex: 1 }))), []);
  // 页尾只剩不到 3cm 不补写
  const smallGap = layoutWith(normalParagraph('next', 40, 2), 680);
  assert.deepEqual(analyzeLayoutGaps(smallGap), []);
});

test('analyzeLayoutGaps：只处理标题行下方的正文段落，空页与无正文样本跳过', () => {
  const empty = { pages: [
    { index: 0, contentBox: { x: 0, y: 0, width: 500, height: 700 }, fragments: [] },
    { index: 1, contentBox: { x: 0, y: 0, width: 500, height: 700 }, fragments: [] },
  ] } as WordLayoutJson;
  assert.deepEqual(analyzeLayoutGaps(empty), []);
  const noLines = {
    pages: [
      { index: 0, contentBox: { x: 0, y: 0, width: 500, height: 700 }, fragments: [{ kind: 'paragraph', box: { x: 0, y: 60, width: 460, height: 100 }, lines: [] }] },
      { index: 1, contentBox: { x: 0, y: 0, width: 500, height: 700 }, fragments: [normalParagraph('next', 40, 2)] },
    ],
  } as WordLayoutJson;
  assert.deepEqual(analyzeLayoutGaps(noLines), []);
});

test('measureDocxLayoutGaps：通过测量器读取完整布局并关闭资源，取消时抛 AbortError', async () => {
  const layout = layoutWith(normalParagraph('next', 40, 2));
  let closed = 0;
  const measurer: WordLayoutMeasurer = {
    async readWordPageAnchors() { throw new Error('不应调用'); },
    async readLayout() { return layout as unknown as Record<string, unknown>; },
    async close() { closed += 1; },
  };
  const gaps = await measureDocxLayoutGaps(Buffer.from('docx'), { createMeasurer: async () => measurer });
  assert.equal(gaps.length, 1);
  assert.equal(closed, 1);

  const noLayout: WordLayoutMeasurer = {
    async readWordPageAnchors() { throw new Error('不应调用'); },
    async close() {},
  };
  await assert.rejects(() => measureDocxLayoutGaps(Buffer.from('docx'), { createMeasurer: async () => noLayout }), /不支持留白检测/);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => measureDocxLayoutGaps(Buffer.from('docx'), { signal: controller.signal, createMeasurer: async () => measurer }),
    (error: Error) => error.name === 'AbortError',
  );
});

test('analyzeLayoutGaps：按书签映射图片前留白到小节与图片，跳过放得下的图片块', () => {
  const source = {
    name: 'yb_layout_0',
    section_id: 's1',
    image: true,
    image_src: 'yibiao-asset://generated-images/a.png',
    image_alt: '图A',
    image_ordinal: 1,
  };
  const buildLayout = (imageHeight: number): WordLayoutJson => ({
    pages: [
      {
        index: 0,
        contentBox: { x: 0, y: 0, width: 500, height: 700 },
        fragments: [normalParagraph('p1', 500, 2)],
      },
      {
        index: 1,
        contentBox: { x: 0, y: 0, width: 500, height: 700 },
        fragments: [
          {
            kind: 'paragraph',
            paragraphId: 'img',
            box: { x: 0, y: 40, width: 460, height: imageHeight },
            lines: [{
              box: { x: 0, y: 40, width: 460, height: imageHeight },
              drawings: [{}],
            }],
            styleId: 'Normal',
          },
          {
            kind: 'paragraph',
            paragraphId: 'caption',
            box: { x: 0, y: 40 + imageHeight, width: 460, height: 20 },
            lines: [{
              box: { x: 0, y: 40 + imageHeight, width: 460, height: 20 },
              spans: [{ text: '图：图A' }],
            }],
          },
        ],
      },
    ],
    destinations: [{ anchor: { name: 'yb_layout_0', paragraphId: 'img' } }],
  } as WordLayoutJson);

  const gaps = analyzeLayoutGaps(buildLayout(200), { layoutSources: [source] });
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].paragraph_id, 'img');
  assert.equal(gaps[0].section_id, 's1');
  assert.equal(gaps[0].image_src, 'yibiao-asset://generated-images/a.png');
  assert.equal(gaps[0].image_alt, '图A');
  assert.equal(gaps[0].image_ordinal, 1);

  // 图片与图注总高度小于留白，图片本可放下，不归因于图片挤出留白。
  assert.deepEqual(analyzeLayoutGaps(buildLayout(40), { layoutSources: [source] }), []);
});
