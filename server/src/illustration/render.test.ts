import assert from 'node:assert/strict';
import test from 'node:test';
import { imageSize } from 'image-size';
import {
  closeImageRenderer,
  compressGeneratedImage,
  isImageRendererAvailable,
  renderHtmlFrameToPng,
  renderHtmlToPng,
  renderMermaidToPng,
  renderSvgToPng,
} from './render';

function pngDimensions(buffer: Buffer): { width: number; height: number } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = imageSize(buffer as any) as { width?: number; height?: number };
  return { width: result.width || 0, height: result.height || 0 };
}

test('renderHtmlToPng 按画框与倍率输出 PNG', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const png = await renderHtmlToPng(
    '<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#1d4ed8;color:#fff;font-size:24px;">配图渲染</div>',
    { width: 400, height: 200, deviceScaleFactor: 2 },
  );
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.deepEqual(pngDimensions(png), { width: 800, height: 400 });
  await closeImageRenderer();
});

test('renderSvgToPng 渲染 SVG 并拒绝无可见图形的源码', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300"><rect x="20" y="20" width="560" height="260" fill="#e0f2fe"/><text x="300" y="160" text-anchor="middle" font-size="32" fill="#0f172a">系统架构</text></svg>';
  const png = await renderSvgToPng(svg, { width: 600, height: 300, deviceScaleFactor: 1 });
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.deepEqual(pngDimensions(png), { width: 600, height: 300 });

  await assert.rejects(
    () => renderSvgToPng('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300"></svg>', { width: 600, height: 300 }),
    /没有可渲染的可见图形内容/,
  );
  await assert.rejects(
    () => renderSvgToPng('<div>不是 SVG</div>', { width: 600, height: 300 }),
    /缺少有效的根 <svg> 元素/,
  );
  await closeImageRenderer();
});

test('renderMermaidToPng 本地渲染 Mermaid 流程图', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const png = await renderMermaidToPng('flowchart TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]', { deviceScaleFactor: 1 });
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  const size = pngDimensions(png);
  assert.ok(size.width > 0 && size.height > 0, '应输出有效尺寸的图片');
  await assert.rejects(() => renderMermaidToPng('   '), /Mermaid 源码为空/);
  await closeImageRenderer();
});

test('renderHtmlFrameToPng 以 body 为画布并返回版面检查问题', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const ok = await renderHtmlFrameToPng(
    '<div style="display:flex;flex-direction:column;height:100%;font-family:sans-serif;"><h2 style="font-size:32px;margin:0 0 16px;">进度甘特图</h2><div style="flex:1;background:#eff6ff;border:1px solid #1d4ed8;border-radius:8px;padding:16px;font-size:26px;">设计 采购 施工</div></div>',
    'wide',
  );
  assert.equal(ok.buffer.subarray(1, 4).toString('latin1'), 'PNG');
  assert.equal(ok.width, 1240);
  assert.equal(ok.height, 827);
  assert.deepEqual(pngDimensions(ok.buffer), { width: 2480, height: 1654 });
  assert.deepEqual(ok.layoutIssues, []);

  const overflow = await renderHtmlFrameToPng(
    '<div style="font-size:26px;width:2000px;">超出画布的超长内容</div>',
    'wide',
  );
  assert.ok(overflow.layoutIssues.length > 0, '应检出文字或元素超出画布');
  assert.ok(overflow.layoutIssues.some((issue) => /超出/.test(issue)));

  const smallFont = await renderHtmlFrameToPng('<div style="font-size:12px;">字号过小</div>', 'wide');
  assert.ok(smallFont.layoutIssues.some((issue) => /字号过小/.test(issue)));
  await closeImageRenderer();
});

test('compressGeneratedImage 缩小超限图片并统一转 JPEG，GIF 原样返回', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const png = await renderHtmlToPng(
    '<div style="width:100%;height:100%;background:#1d4ed8;"></div>',
    { width: 1200, height: 900, deviceScaleFactor: 2 },
  );
  assert.deepEqual(pngDimensions(png), { width: 2400, height: 1800 });
  const compressed = await compressGeneratedImage(png, 'png');
  assert.equal(compressed.extension, 'jpg');
  assert.equal(compressed.buffer.subarray(0, 3).toString('latin1').slice(0, 2), '\xff\xd8', '应输出 JPEG 字节');
  assert.deepEqual(pngDimensions(compressed.buffer), { width: 1920, height: 1440 });

  const gif = Buffer.from('GIF89a');
  const passthrough = await compressGeneratedImage(gif, 'gif');
  assert.equal(passthrough.extension, 'gif');
  assert.equal(passthrough.buffer, gif);

  const invalid = await compressGeneratedImage(Buffer.from('not-an-image'), 'png');
  assert.equal(invalid.extension, 'png');
  await closeImageRenderer();
});
