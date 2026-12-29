import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildImageFrameUserPrompt,
  buildImageSourceSystemPrompt,
  extractAiSource,
  SVG_MODE_EXTENSIONS,
} from './sources';

test('extractAiSource 支持纯源码与唯一代码块，并校验围栏语言', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 827"><rect x="1" y="1" width="10" height="10"/></svg>';
  assert.equal(extractAiSource(svg, 'diagram'), svg);
  assert.equal(extractAiSource('```svg\n' + svg + '\n```', 'diagram'), svg);
  assert.equal(extractAiSource('```xml\n' + svg + '\n```', 'diagram'), svg);

  assert.throws(() => extractAiSource('```html\n' + svg + '\n```', 'diagram'), /围栏语言应为 svg\/xml/);
  assert.throws(() => extractAiSource('```svg\n' + svg + '\n```\n```svg\n' + svg + '\n```', 'diagram'), /唯一完整代码块/);
  assert.throws(() => extractAiSource('<div>no svg</div>', 'diagram'), /完整的 <svg>/);
});

test('extractAiSource 校验 infographic 与 anatomy 的源码形态', () => {
  const dsl = 'infographic sequence-circular-simple\ndata\n  title 示例';
  assert.equal(extractAiSource('```infographic\n' + dsl + '\n```', 'infographic'), dsl);
  assert.throws(() => extractAiSource('data\n  title 缺少模板行', 'infographic'), /首行必须为 "infographic <模板名>"/);

  const iso = 'return kit.bidFigureSvg({ width, height });';
  assert.equal(extractAiSource('```js\n' + iso + '\n```', 'anatomy'), iso);
  assert.throws(() => extractAiSource('const a = 1;', 'anatomy'), /必须包含 return 语句/);
});

test('buildImageSourceSystemPrompt 按子引擎注入不同约束', () => {
  const infographic = buildImageSourceSystemPrompt('infographic');
  assert.match(infographic, /AntV Infographic/);
  assert.match(infographic, /icon 字段只从本地离线图标键中选择/);

  const diagram = buildImageSourceSystemPrompt('diagram');
  assert.match(diagram, /出版级蓝图风纯 SVG/);
  assert.match(diagram, /layer-bg/);

  const anatomy = buildImageSourceSystemPrompt('anatomy');
  assert.match(anatomy, /kit\.bidFigureSvg/);

  const withAppendix = buildImageSourceSystemPrompt('diagram', '附加要求：只用蓝色系。');
  assert.match(withAppendix, /附加要求：只用蓝色系。$/);
});

test('buildImageFrameUserPrompt 给出画框尺寸并拒绝非法 frame_size', () => {
  assert.match(buildImageFrameUserPrompt('diagram', 'wide', '画一个流程'), /1240×827/);
  assert.match(buildImageFrameUserPrompt('infographic', 'square', '画信息图'), /1240×1240/);
  assert.match(buildImageFrameUserPrompt('anatomy', 'tall', '画机房'), /height=1653/);
  assert.throws(() => buildImageFrameUserPrompt('diagram', 'huge', 'x'), /合法的 frame_size/);
});

test('SVG_MODE_EXTENSIONS 与桌面约定一致', () => {
  assert.deepEqual(SVG_MODE_EXTENSIONS, { infographic: '.infographic', diagram: '.svg', anatomy: '.iso.js' });
});
