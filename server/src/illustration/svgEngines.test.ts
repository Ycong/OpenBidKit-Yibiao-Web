import assert from 'node:assert/strict';
import test from 'node:test';
import { imageSize } from 'image-size';
import { buildInfographicInitScript, buildInfographicInvokeScript, renderInfographicToPng } from './infographic';
import { compileIsoScriptToSvg, renderIsoScriptToPng } from './iso';
import { closeImageRenderer, isImageRendererAvailable, withRenderPage } from './render';

function pngDimensions(buffer: Buffer): { width: number; height: number } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = imageSize(buffer as any) as { width?: number; height?: number };
  return { width: result.width || 0, height: result.height || 0 };
}

async function pixelStats(png: Buffer): Promise<{ width: number; height: number; colored: number; nonWhite: number }> {
  return withRenderPage({ width: 16, height: 16, deviceScaleFactor: 1 }, (page) => page.evaluate(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(png.toString('base64'))}), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let colored = 0;
    let nonWhite = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] !== data[i + 1] || data[i + 1] !== data[i + 2]) colored += 1;
      if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) nonWhite += 1;
    }
    return { width: bitmap.width, height: bitmap.height, colored, nonWhite };
  })()`)) as Promise<{ width: number; height: number; colored: number; nonWhite: number }>;
}

const INFOGRAPHIC_DSL = `infographic sequence-circular-simple
data
  title PDCA质量闭环管理
  desc 围绕质量目标实现全过程持续改进
  sequences
    - label 计划制定
      desc 明确质量控制标准与关键检查点
      icon clipboard
    - label 过程实施
      desc 按工艺规范组织现场施工与交底
      icon wrench
    - label 检验核查
      desc 分项验收并记录偏差问题清单
      icon search
    - label 整改闭环
      desc 根因分析并固化预防改进措施
      icon check`;

const SMALL_INFOGRAPHIC_DSL = `infographic list-grid-badge-card
data
  title 质量要点
  lists
    - label 过程检查
      desc 关键工序旁站`;

const ISO_SCRIPT = `const base = { x: 0, y: 0, w: 120, d: 80, r: 3 };
const proj = kit.fitProjection(kit.boxCorners(base, 0, 26), width, height, { pad: 175, headroom: 105 });
const body = [kit.solidSvg(kit.slabOf(base, 0, 4, proj), { tone: 'mid', halo: true, className: 'iso-tint-slate' })];
body.push(kit.solidSvg(kit.slabOf({ x: 8, y: 8, w: 42, d: 30, r: 2 }, 4, 18, proj), { tone: 'hi', className: 'iso-tint-blue' }));
const overlays = [kit.calloutSvg({ anchor: kit.iso([29, 23, 22], proj), elbow: [310, 200], labelPos: [48, 200], text: '核心机房区', align: 'left', tone: 'blue' })];
return kit.bidFigureSvg({ width, height, title: '安装调试阶段场地空间布置示意', subtitle: '分区作业与主通道隔离管控', body, overlays, legend: [{ tint: 'blue', label: '核心机房' }] });`;

test('renderInfographicToPng 渲染 AntV 信息图 DSL', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const png = await renderInfographicToPng(INFOGRAPHIC_DSL, { frameSize: 'wide', deviceScaleFactor: 1 });
  try {
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    const dims = pngDimensions(png);
    assert.ok(dims.width >= 320 && dims.width <= 1240, `宽度应在 320..1240，实际 ${dims.width}`);
    assert.ok(dims.height >= 200 && dims.height <= 1800, `高度应在 200..1800，实际 ${dims.height}`);
    assert.notDeepEqual(dims, { width: 1240, height: 827 }, '输出尺寸应随内容自适应，不再是旧固定画框');
  } finally {
    await closeImageRenderer();
  }
});

test('renderInfographicToPng 拒绝外网资源与未知模板', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  await assert.rejects(
    () => renderInfographicToPng('infographic sequence-circular-simple\ndata\n  title x\n  icon ref:remote:https://example.com/a.svg', { frameSize: 'wide' }),
    /禁止引用外网资源/,
  );
  await assert.rejects(
    () => renderInfographicToPng('infographic no-such-template-xyz\ndata\n  title 示例', { frameSize: 'wide' }),
    /未知的 Infographic 模板名/,
  );
  await closeImageRenderer();
});

test('Infographic 初始化脚本加宽流程/时序模板间距并切换灰阶主题', () => {
  const script = buildInfographicInitScript({
    INFOGRAPHIC_ICONS: { check: '<svg></svg>' },
    ICON_ALIASES: {},
    FALLBACK_ICON_SVG: '<svg></svg>',
  });
  assert.match(script, /lib\.getTemplates\(\)/);
  assert.match(script, /lib\.registerTemplate\(key/);
  assert.match(script, /ranksep: isLr \? 130 : 84/);
  assert.match(script, /nodesep: 56/);
  assert.match(script, /key\.startsWith\('sequence-interaction-'\)/);
  assert.match(script, /width: isPill \? 220 : Math\.max\(Number\(tpl\.design\.item\.width\) \|\| 0, 196\)/);
  assert.match(script, /height: 54/);
  assert.match(script, /padding: 0/);
  assert.match(script, /cfg\.monochrome \?/);
  assert.match(script, /#111111/);
  assert.match(script, /#2b2b2b/);
  assert.match(script, /#444444/);
  assert.match(script, /#5e5e5e/);
  assert.match(script, /#777777/);
  assert.match(script, /#333333/);
});

test('Infographic 调用脚本默认输出彩色主题标记，显式开启时输出 monochrome=true', () => {
  const normal = buildInfographicInvokeScript('infographic sequence-circular-simple\ndata\n  title 示例', 1240, 827, 1000);
  const monochrome = buildInfographicInvokeScript('infographic sequence-circular-simple\ndata\n  title 示例', 1240, 827, 1000, true);
  assert.match(normal, /"monochrome":false/);
  assert.match(normal, /"maxHeight":1800/);
  assert.match(monochrome, /"monochrome":true/);
});

test('renderInfographicToPng 按内容 bbox 裁边，输出尺寸自适应且不超上限', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const png = await renderInfographicToPng(SMALL_INFOGRAPHIC_DSL, { frameSize: 'wide', deviceScaleFactor: 1 });
  try {
    const dims = pngDimensions(png);
    assert.ok(dims.width >= 320 && dims.width <= 1240, `裁剪后宽度应在 320..1240，实际 ${dims.width}`);
    assert.ok(dims.height >= 200 && dims.height <= 827, `裁剪后高度应在 200..827，实际 ${dims.height}`);
    assert.ok(dims.width < 1240 || dims.height < 827, `小内容应至少一维小于旧固定画框，实际 ${dims.width}×${dims.height}`);
  } finally {
    await closeImageRenderer();
  }
});

test('renderInfographicToPng 暗标输出纯灰阶且明标保留彩色', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  try {
    const coloredPng = await renderInfographicToPng(INFOGRAPHIC_DSL, { frameSize: 'wide', deviceScaleFactor: 1 });
    const monochromePng = await renderInfographicToPng(INFOGRAPHIC_DSL, { frameSize: 'wide', deviceScaleFactor: 1, monochrome: true });
    const colored = await pixelStats(coloredPng);
    const monochrome = await pixelStats(monochromePng);
    assert.ok(colored.colored > 0, '明标配图应包含彩色像素');
    assert.equal(monochrome.colored, 0, '暗标配图不应包含任何非灰阶像素');
    assert.ok(monochrome.nonWhite > 0, '暗标配图应保留可见的灰阶内容');
  } finally {
    await closeImageRenderer();
  }
});

test('compileIsoScriptToSvg 执行 iso-kit 脚本并输出完整 SVG', async () => {
  const svg = await compileIsoScriptToSvg(ISO_SCRIPT, 1240, 827);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /安装调试阶段场地空间布置示意/);
  assert.match(svg, /核心机房区/);
  await assert.rejects(() => compileIsoScriptToSvg('return 123;', 1240, 827), /必须返回完整的 <svg>/);
  await assert.rejects(() => compileIsoScriptToSvg('while (true) {}', 1240, 827), /脚本执行失败/);
});

test('renderIsoScriptToPng 渲染等轴测工程图为 PNG', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const png = await renderIsoScriptToPng(ISO_SCRIPT, { frameSize: 'wide', deviceScaleFactor: 1 });
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.deepEqual(pngDimensions(png), { width: 1240, height: 827 });
  await closeImageRenderer();
});
