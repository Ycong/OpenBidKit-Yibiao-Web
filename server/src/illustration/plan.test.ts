import assert from 'node:assert/strict';
import test from 'node:test';
import { buildIllustrationPlanMessages, normalizeIllustrationPlan, selectFiguresWithinBudget, validateIllustrationPlan } from './plan';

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
    svgMode: 'diagram',
    frameSize: 'wide',
    caption: '实施流程',
    prompt: '画一个实施流程图',
    insertAfter: '第一步',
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
  assert.match(messages[0].content, /流程图=svg:diagram/);
  assert.match(messages[0].content, /思维导图=svg:infographic/);
  assert.match(messages[0].content, /平面布置图=svg:anatomy/);
  assert.match(messages[1].content, /小节标题：实施流程/);
});
