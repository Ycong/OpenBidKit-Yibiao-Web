import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeImageRenderer, isImageRendererAvailable } from './render';
import { generateSvgFigure } from './svgFigure';

const SVG_SOURCE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 827" width="1240" height="827"><rect x="40" y="40" width="1160" height="747" fill="#eff6ff" stroke="#1d4ed8"/><text x="620" y="120" text-anchor="middle" font-size="32" fill="#0f172a">实施流程</text></svg>';

test('generateSvgFigure 生成源码、渲染并保存为生成图资产', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-svg-figure-'));
  try {
    const calls: Array<{ messages: Array<{ role: string; content: string }>; logTitle?: string }> = [];
    const result = await generateSvgFigure(
      { svgMode: 'diagram', frameSize: 'wide', prompt: '画实施流程', caption: '实施流程' },
      {
        workspaceDir,
        chat: async (request) => {
          calls.push(request);
          return `\`\`\`svg\n${SVG_SOURCE}\n\`\`\``;
        },
      },
    );

    assert.equal(result.attempts, 1);
    assert.equal(result.svgMode, 'diagram');
    assert.equal(result.frameSize, 'wide');
    assert.match(result.asset.assetUrl, /^yibiao-asset:\/\/generated-images\//);
    assert.ok(fs.existsSync(result.asset.filePath), '生成图应落盘到 generated-images');
    assert.ok(fs.existsSync(result.sourcePath), '源码应落盘到 generated-sources');
    assert.equal(path.extname(result.sourcePath), '.svg');
    assert.ok(result.width > 0 && result.height > 0);
    assert.equal(calls.length, 1);
    assert.match(calls[0].messages[0].content, /出版级蓝图风纯 SVG/);
    assert.match(calls[0].messages[1].content, /1240×827/);
    assert.match(String(calls[0].logTitle), /正文配图源码-diagram/);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('generateSvgFigure 提取或渲染失败时把错误回给模型修复', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-svg-figure-'));
  try {
    let call = 0;
    const lastMessages: string[] = [];
    const result = await generateSvgFigure(
      { svgMode: 'diagram', frameSize: 'wide', prompt: '画实施流程' },
      {
        workspaceDir,
        chat: async (request) => {
          call += 1;
          lastMessages.push(request.messages[request.messages.length - 1].content);
          if (call === 1) return '这里没有可提取的源码';
          if (call === 2) return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 827"><rect width="1240" height="827" fill="#ffffff"/></svg>';
          return SVG_SOURCE;
        },
      },
    );

    assert.equal(result.attempts, 3);
    assert.equal(call, 3);
    assert.match(lastMessages[1], /上一版输出未能提取有效源码/);
    assert.match(lastMessages[2], /本地转图渲染失败/);
    assert.ok(fs.existsSync(result.asset.filePath));
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('generateSvgFigure 修复次数耗尽后抛出最后错误', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-svg-figure-'));
  try {
    let call = 0;
    await assert.rejects(
      () => generateSvgFigure(
        { svgMode: 'diagram', frameSize: 'wide', prompt: '画实施流程' },
        { workspaceDir, chat: async () => { call += 1; return '仍然不是源码'; } },
      ),
      /配图生成失败（已自动修复 2 次）/,
    );
    assert.equal(call, 3);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('generateSvgFigure 将暗标附录追加到 system 提示词末尾', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-svg-figure-'));
  try {
    const calls: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    await assert.rejects(
      () => generateSvgFigure(
        { svgMode: 'diagram', frameSize: 'wide', prompt: '画实施流程' },
        {
          workspaceDir,
          appendix: '暗标纯黑白灰阶工程示意图，严禁出现任何彩色色值或企业名称徽标。',
          chat: async (request) => {
            calls.push(request);
            return '仍然不是源码';
          },
        },
      ),
      /配图生成失败（已自动修复 2 次）/,
    );
    assert.ok(calls.length >= 1);
    assert.match(
      calls[0].messages[0].content,
      /暗标纯黑白灰阶工程示意图，严禁出现任何彩色色值或企业名称徽标。$/,
    );
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});
