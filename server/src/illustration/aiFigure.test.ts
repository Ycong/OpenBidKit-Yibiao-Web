import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { generateAiFigure } from './aiFigure';
import { closeImageRenderer } from './render';

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('generateAiFigure 调用生图服务、压缩并保存生成图资产', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-ai-figure-'));
  try {
    const calls: Array<Record<string, unknown>> = [];
    const result = await generateAiFigure(
      { prompt: '机房内景', style: 'realistic_photo', frameSize: 'square', title: '机房效果', caption: '机房建成效果' },
      {
        workspaceDir,
        generateImage: async (request) => {
          calls.push(request);
          return { success: true, buffer: TINY_PNG, mime_type: 'image/png', provider: 'custom', title: '机房效果' };
        },
      },
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].prompt, '机房内景');
    assert.equal(calls[0].style, 'realistic_photo');
    assert.equal(calls[0].frame_size, 'square');
    assert.equal(calls[0].title, '机房效果');
    assert.equal(result.style, 'realistic_photo');
    assert.equal(result.frameSize, 'square');
    assert.equal(result.attempts, 1);
    assert.match(result.asset.assetUrl, /^yibiao-asset:\/\/generated-images\//);
    assert.ok(fs.existsSync(result.asset.filePath));
    assert.ok(result.width > 0 && result.height > 0);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('generateAiFigure 要求有效画面形式与图片数据', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-ai-figure-'));
  try {
    await assert.rejects(
      () => generateAiFigure(
        { prompt: '机房内景', frameSize: 'wide' },
        { workspaceDir, generateImage: async () => ({ success: true, buffer: TINY_PNG, mime_type: 'image/png' }) },
      ),
      /必须指定有效的画面形式/,
    );
    await assert.rejects(
      () => generateAiFigure(
        { prompt: '机房内景', style: 'realistic_photo', frameSize: 'wide' },
        { workspaceDir, generateImage: async () => ({ success: true, buffer: Buffer.alloc(0), mime_type: 'image/png' }) },
      ),
      /未返回有效图片数据/,
    );
    await assert.rejects(
      () => generateAiFigure(
        { prompt: '   ', style: 'realistic_photo', frameSize: 'wide' },
        { workspaceDir, generateImage: async () => ({ success: true, buffer: TINY_PNG, mime_type: 'image/png' }) },
      ),
      /内容要求不能为空/,
    );
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('generateAiFigure 将暗标附录追加到生图提示词末尾', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-ai-figure-'));
  try {
    const calls: Array<Record<string, unknown>> = [];
    await generateAiFigure(
      { prompt: '机房内景', style: 'realistic_photo', frameSize: 'square' },
      {
        workspaceDir,
        appendix: '纯黑白单色线条工程图，白底黑灰线条，严禁彩色与文字水印。',
        generateImage: async (request) => {
          calls.push(request);
          return { success: true, buffer: TINY_PNG, mime_type: 'image/png' };
        },
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].prompt, '机房内景\n\n纯黑白单色线条工程图，白底黑灰线条，严禁彩色与文字水印。');
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});
