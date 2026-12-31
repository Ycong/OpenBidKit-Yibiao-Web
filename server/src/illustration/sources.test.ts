import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHtmlFrameUserPrompt,
  buildHtmlSourceSystemPrompt,
  buildImageFrameUserPrompt,
  buildImageSourceSystemPrompt,
  extractAiSource,
  HTML_IMAGE_TYPE_TABLE,
  HTML_SOURCE_EXTENSION,
  SVG_IMAGE_TYPE_TABLE,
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

test('extractAiSource 支持 html 源码并拒绝脚本或空内容', () => {
  const html = '<div class="chart"><h2>进度甘特图</h2></div>';
  assert.equal(extractAiSource('```html\n' + html + '\n```', 'html'), html);
  assert.equal(extractAiSource(html, 'html'), html);
  assert.throws(() => extractAiSource('   ', 'html'), /AI 源码不能为空/);
  assert.throws(() => extractAiSource('没有标签的纯文字', 'html'), /有效的 HTML 元素标签/);
  assert.throws(() => extractAiSource('<div><script>alert(1)</script></div>', 'html'), /禁止使用 <script> 脚本/);
  assert.throws(() => extractAiSource('```svg\n' + html + '\n```', 'html'), /围栏语言应为 html/);
});

test('HTML 配图提示词与画框约束', () => {
  const system = buildHtmlSourceSystemPrompt();
  assert.match(system, /HTML\/CSS 与内嵌图表图形/);
  assert.match(system, /body 为画布/);
  assert.match(system, /四周40px内边距/);
  assert.match(system, /不小于24px/);
  assert.match(buildHtmlSourceSystemPrompt('附加要求'), /附加要求$/);
  assert.match(buildHtmlFrameUserPrompt('wide', '画甘特图'), /1240×827px/);
  assert.match(buildHtmlFrameUserPrompt('wide', '画甘特图'), /1160×747px/);
  assert.throws(() => buildHtmlFrameUserPrompt('huge', 'x'), /合法的 frame_size/);
  assert.match(HTML_IMAGE_TYPE_TABLE, /甘特图=html/);
  assert.equal(HTML_SOURCE_EXTENSION, '.html');
});

test('SVG 配图路由与提示词对齐上游新路由和暗标约束', () => {
  const movedTypes = ['流程图', '拓扑图', '实体关系图', '逻辑关系图', '时序图', '状态图', '进度网络图', '泳道图'];
  for (const name of movedTypes) {
    assert.match(SVG_IMAGE_TYPE_TABLE, new RegExp(`^${name}=svg:infographic$`, 'm'));
  }
  for (const name of ['雷达图', '桑基图', '韦恩图']) {
    assert.doesNotMatch(SVG_IMAGE_TYPE_TABLE, new RegExp(`^${name}=`, 'm'));
    assert.match(HTML_IMAGE_TYPE_TABLE, new RegExp(`^${name}=html$`, 'm'));
  }
  assert.doesNotMatch(SVG_IMAGE_TYPE_TABLE, /选型边界/);

  const infographic = buildImageSourceSystemPrompt('infographic');
  assert.match(infographic, /禁止在源码中编写 theme、palette 或任何颜色色值/);
  assert.doesNotMatch(infographic, /可微调可用 "theme light"/);
  for (const template of [
    'relation-dagre-flow-lr-badge-card',
    'relation-dagre-flow-tb-badge-card',
    'relation-dagre-flow-lr-compact-card',
    'relation-dagre-flow-tb-compact-card',
    'sequence-interaction-default-badge-card',
    'sequence-interaction-default-rounded-rect-node',
    'sequence-snake-steps-compact-card',
  ]) {
    assert.ok(infographic.includes(template), `缺少模板 ${template}`);
  }
  assert.match(infographic, /DSL 范例 1（拓扑\/分支流程\/状态\/进度网络）：/);
  assert.match(infographic, /DSL 范例 2（时序\/跨泳道流转）：/);
  assert.match(infographic, /infographic relation-dagre-flow-tb-badge-card/);
  assert.match(infographic, /infographic sequence-interaction-default-badge-card/);
  assert.doesNotMatch(infographic, /infographic sequence-circular-simple/);
  assert.match(buildHtmlSourceSystemPrompt(), /雷达图、桑基图、韦恩图/);
});
