import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDualLayerPdfWriter } from './pdfWriter';
import { probePdf, probePdfSummary } from './pdfInspect';
import { readJpegSize } from './convert';

// 1x1 白色 JPEG（只用于验证图片对象与页面结构，不参与视觉比对）。
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

test('readJpegSize 读取 SOF 尺寸，非 JPEG 返回 null', () => {
  assert.deepEqual(readJpegSize(TINY_JPEG), { width: 1, height: 1 });
  assert.equal(readJpegSize(Buffer.from('not-a-jpeg')), null);
  assert.equal(readJpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02])), null);
});

test('双层 PDF 写入器：不可见文字层、图片页、书签与标题', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dual-layer-pdf-test-'));
  const output = path.join(dir, 'nested', 'out.pdf');
  try {
    const writer = await createDualLayerPdfWriter(output);
    const firstTexts = [
      { text: 'Hello 世界 😀', matrix: [12, 0, 0, 12, 72, 700] as [number, number, number, number, number, number], advance: 200 },
      { text: 'Second line', matrix: [10, 0, 0, 10, 72, 680] as [number, number, number, number, number, number], advance: 100 },
    ];
    await writer.addPage({ width: 595, height: 842, jpeg: TINY_JPEG, imageWidth: 1, imageHeight: 1, texts: firstTexts });
    await writer.addPage({
      width: 842,
      height: 595,
      jpeg: TINY_JPEG,
      imageWidth: 1,
      imageHeight: 1,
      texts: [{ text: '第二页 文字', matrix: [11, 0, 0, 11, 50, 500], advance: 120 }],
    });
    const finished = await writer.finish({
      title: '双层 PDF 测试',
      outline: [
        {
          title: '第一章 总则',
          pageIndex: 0,
          top: 800,
          children: [{ title: '1.1 小节', pageIndex: 1, top: 520, children: [] }],
        },
      ],
    });
    assert.deepEqual(finished, { pageCount: 2 });

    const bytes = await fs.promises.readFile(output);
    assert.equal(bytes.subarray(0, 8).toString('latin1'), '%PDF-1.5');
    assert.match(bytes.toString('latin1'), /\/BaseFont \/GlyphLessFont/);
    assert.match(bytes.toString('latin1'), /\/Outlines/);

    // pdfjs 独立解析：验证可搜索文字、页尺寸、图片区域与书签。
    const probe = await probePdf(bytes);
    assert.equal(probe.pageCount, 2);
    assert.deepEqual([probe.pages[0].width, probe.pages[0].height], [595, 842]);
    assert.deepEqual([probe.pages[1].width, probe.pages[1].height], [842, 595]);
    const firstPageText = probe.pages[0].texts.map((item) => item.text).join('');
    assert.match(firstPageText, /Hello 世界 😀/);
    assert.match(firstPageText, /Second line/);
    assert.match(probe.pages[1].texts.map((item) => item.text).join(''), /第二页 文字/);
    const hello = probe.pages[0].texts.find((item) => item.text.includes('Hello'));
    assert.ok(hello);
    assert.ok(Math.abs(hello.matrix[4] - 72) < 0.01);
    assert.ok(Math.abs(hello.matrix[5] - 700) < 0.01);
    // 整行宽度被横向缩放撑到 200：pdfjs 会按空格拆成多段，累加各段 advance 验证。
    const lineItems = probe.pages[0].texts.filter((item) => Math.abs(item.matrix[5] - 700) < 0.01);
    const lineAdvance = lineItems.reduce((sum, item) => sum + item.advance, 0);
    assert.ok(Math.abs(lineAdvance - 200) < 2, `line advance ${lineAdvance}`);
    assert.equal(probe.pages[0].imageRegions.length, 1);
    assert.equal(probe.outline.length, 1);
    assert.equal(probe.outline[0].title, '第一章 总则');
    assert.equal(probe.outline[0].children[0].pageIndex, 1);
    assert.equal(probe.title, '双层 PDF 测试');

    const summary = await probePdfSummary(bytes);
    assert.equal(summary.pageCount, 2);
    assert.deepEqual(summary.pages[1], { width: 842, height: 595 });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('双层 PDF 写入器：abort 清理临时文件且不留下目标文件', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dual-layer-pdf-abort-'));
  const output = path.join(dir, 'aborted.pdf');
  try {
    const writer = await createDualLayerPdfWriter(output);
    await writer.addPage({
      width: 100,
      height: 100,
      jpeg: TINY_JPEG,
      imageWidth: 1,
      imageHeight: 1,
      texts: [{ text: 'aborted', matrix: [10, 0, 0, 10, 10, 10], advance: 50 }],
    });
    await writer.abort();
    const files = await fs.promises.readdir(dir);
    assert.deepEqual(files, []);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('probePdf 拒绝非 PDF 与空文件', async () => {
  await assert.rejects(() => probePdf(Buffer.from('not pdf')), /不是有效的 PDF/);
  await assert.rejects(() => probePdfSummary(Buffer.alloc(0)), /不是有效的 PDF/);
});
