import assert from 'node:assert/strict';
import test from 'node:test';
import { buildIllustrationPlanMessages, buildImageTypeTable, normalizeIllustrationPlan, parseHtmlImageTypes, selectFiguresWithinBudget, validateIllustrationPlan } from './plan';

test('normalizeIllustrationPlan 过滤非法项、去重并限制数量', () => {
  const result = normalizeIllustrationPlan({
    figures: [
      { svg_mode: 'diagram', frame_size: 'wide', caption: '图：实施流程', prompt: '画一个实施流程图', insert_after: '第一步' },
      { svg_mode: 'diagram', frame_size: 'wide', caption: '实施流程', prompt: '画一个实施流程图' },
      { svg_mode: 'unknown', frame_size: 'wide', caption: '非法引擎', prompt: 'x' },
      { svg_mode: 'infographic', frame_size: 'huge', caption: '非法画框', prompt: 'x' },
      { svg_mode: 'anatomy', frame_size: 'square', caption: '机房布置', prompt: '' },
      { svg_mode: 'anatomy', frame_size: 'panorama', caption: '机房布置', prompt: '画机房三维布置', insert_after: '机房' },
    ],
  }, 2);

  assert.equal(result.figures.length, 2);
  assert.deepEqual(result.figures[0], {
    kind: 'svg',
    frameSize: 'wide',
    caption: '实施流程',
    prompt: '画一个实施流程图',
    insertAfter: '第一步',
    svgMode: 'diagram',
  });
  assert.equal(result.figures[1].svgMode, 'anatomy');
  assert.equal(result.figures[1].frameSize, 'panorama');
  assert.equal(normalizeIllustrationPlan({ figures: [] }, 3).figures.length, 0);
  assert.equal(normalizeIllustrationPlan(null, 3).figures.length, 0);
});

test('validateIllustrationPlan 要求 figures 数组', () => {
  assert.doesNotThrow(() => validateIllustrationPlan({ figures: [] }));
  assert.throws(() => validateIllustrationPlan({ items: [] }), /figures 数组/);
  assert.throws(() => validateIllustrationPlan(null), /figures 数组/);
});

test('selectFiguresWithinBudget 按小节轮流取，避免配额被前几个小节吃光', () => {
  const planned = [
    { sectionId: 's1', name: 'a1' },
    { sectionId: 's1', name: 'a2' },
    { sectionId: 's2', name: 'b1' },
    { sectionId: 's2', name: 'b2' },
    { sectionId: 's3', name: 'c1' },
  ];
  assert.deepEqual(selectFiguresWithinBudget(planned, 3).map((item) => item.name), ['a1', 'b1', 'c1']);
  assert.deepEqual(selectFiguresWithinBudget(planned, 4).map((item) => item.name), ['a1', 'b1', 'c1', 'a2']);
  assert.equal(selectFiguresWithinBudget(planned, 0).length, 0);
  assert.equal(selectFiguresWithinBudget(planned, 99).length, 5);
});

test('buildIllustrationPlanMessages 注入数量上限与子引擎对照表', () => {
  const messages = buildIllustrationPlanMessages({ sectionTitle: '实施流程', content: '第一步…', maxFigures: 2 });
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /每个小节最多 2 张图/);
  assert.match(messages[0].content, /流程图=svg:infographic/);
  assert.match(messages[0].content, /思维导图=svg:infographic/);
  assert.match(messages[0].content, /平面布置图=svg:anatomy/);
  assert.match(messages[1].content, /小节标题：实施流程/);
});

test('normalizeIllustrationPlan 支持 svg / html / ai 三类生成方式并校验必填项', () => {
  const result = normalizeIllustrationPlan({
    figures: [
      { kind: 'svg', svg_mode: 'diagram', frame_size: 'wide', caption: '流程图', prompt: '画流程', insert_after: '第一步' },
      { kind: 'html', frame_size: 'wide', caption: '进度甘特图', prompt: '画甘特图', insert_after: '计划' },
      { kind: 'ai', style: 'realistic_photo', frame_size: 'square', caption: '机房效果', prompt: '机房内景', insert_after: '机房' },
      { kind: 'ai', frame_size: 'wide', caption: '缺少风格', prompt: 'x' },
      { kind: 'ai', style: 'unknown-style', frame_size: 'wide', caption: '非法风格', prompt: 'x' },
      { kind: 'html', frame_size: 'huge', caption: '非法画框', prompt: 'x' },
    ],
  }, 5);

  assert.deepEqual(result.figures.map((item) => item.kind), ['svg', 'html', 'ai']);
  assert.equal(result.figures[0].svgMode, 'diagram');
  assert.equal(result.figures[1].svgMode, undefined);
  assert.equal(result.figures[2].style, 'realistic_photo');

  const onlySvg = normalizeIllustrationPlan({
    figures: [
      { kind: 'html', frame_size: 'wide', caption: '甘特图', prompt: '画甘特图' },
      { kind: 'svg', svg_mode: 'infographic', frame_size: 'wide', caption: '层级图', prompt: '画层级' },
    ],
  }, 5, { enabledKinds: ['svg'] });
  assert.deepEqual(onlySvg.figures.map((item) => item.kind), ['svg']);
});

test('buildImageTypeTable 按启用方式裁剪并降级类型', () => {
  const svgOnly = buildImageTypeTable(['svg']);
  assert.match(svgOnly, /流程图=svg:infographic/);
  assert.match(svgOnly, /甘特图=svg:diagram/);
  assert.match(svgOnly, /雷达图=svg:diagram/);
  assert.match(svgOnly, /时间轴图=svg:infographic/);
  assert.match(svgOnly, /对比示意图=svg:infographic/);
  assert.match(svgOnly, /效果图=svg:anatomy/);
  assert.doesNotMatch(svgOnly, /=html/);
  assert.doesNotMatch(svgOnly, /=ai$/m);

  const all = buildImageTypeTable(['svg', 'html', 'ai']);
  assert.match(all, /甘特图=html/);
  assert.match(all, /效果图=ai/);

  const restricted = buildImageTypeTable(['svg', 'html'], ['甘特图']);
  assert.match(restricted, /甘特图=html/);
  assert.match(restricted, /时间轴图=svg:infographic/);
  assert.deepEqual(parseHtmlImageTypes('甘特图、时间轴图, 仪表图'), ['甘特图', '时间轴图', '仪表图']);
});

test('HTML 类型表覆盖雷达图、桑基图与韦恩图，并保留用户 HTML 列表过滤', () => {
  const all = buildImageTypeTable(['svg', 'html']);
  for (const name of ['雷达图', '桑基图', '韦恩图']) {
    assert.match(all, new RegExp(`^${name}=html$`, 'm'));
  }
  assert.match(all, /流程图=svg:infographic/);
  const restricted = buildImageTypeTable(['svg', 'html'], ['甘特图']);
  assert.match(restricted, /甘特图=html/);
  assert.match(restricted, /雷达图=svg:diagram/);
  assert.match(restricted, /流程图=svg:infographic/);
});

test('selectFiguresWithinBudget 支持分方式上限', () => {
  const planned = [
    { sectionId: 's1', figure: { kind: 'svg' as const }, name: 'svg1' },
    { sectionId: 's1', figure: { kind: 'ai' as const }, name: 'ai1' },
    { sectionId: 's2', figure: { kind: 'ai' as const }, name: 'ai2' },
    { sectionId: 's2', figure: { kind: 'html' as const }, name: 'html1' },
    { sectionId: 's3', figure: { kind: 'svg' as const }, name: 'svg2' },
  ];
  assert.deepEqual(
    selectFiguresWithinBudget(planned, 5, { svg: 1, ai: 1, html: 1 }).map((item) => item.name),
    ['svg1', 'ai2', 'html1'],
  );
  assert.deepEqual(
    selectFiguresWithinBudget(planned, 3, { ai: 2 }).map((item) => item.name),
    ['svg1', 'ai2', 'svg2'],
  );
});

test('buildIllustrationPlanMessages 按启用方式注入对照表与风格列表', () => {
  const messages = buildIllustrationPlanMessages({
    sectionTitle: '进度计划',
    content: '第一步…',
    maxFigures: 3,
    enabledKinds: ['svg', 'html', 'ai'],
    htmlImageTypes: ['甘特图'],
  });
  assert.match(messages[0].content, /甘特图=html/);
  assert.match(messages[0].content, /效果图=ai/);
  assert.match(messages[0].content, /realistic_photo=写实摄影/);
  assert.match(messages[0].content, /kind=ai：必须填写 style/);
  assert.match(messages[0].content, /可用生成方式：svg \/ html \/ ai/);

  const svgOnly = buildIllustrationPlanMessages({ sectionTitle: '流程', content: '正文', maxFigures: 1, enabledKinds: ['svg'] });
  assert.doesNotMatch(svgOnly[0].content, /kind=ai/);
  assert.doesNotMatch(svgOnly[0].content, /甘特图=html/);
});
