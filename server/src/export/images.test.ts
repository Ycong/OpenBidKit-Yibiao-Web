import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { describeImageSourceForLog, loadImage } from './images';

// 64x40 纯色 PNG（见 assets.test.ts 同源测试数据）
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAWUlEQVR4nO3PUQkAIBTAwFfESuY3jiH8OITBAtxm7fN1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBTgaetaxwK1gAAAAASUVORK5CYII=';

test('loadImage 按 baseDir 解析 yibiao-asset:// 配图', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-export-images-'));
  try {
    const dir = path.join(workspaceDir, 'generated-images');
    fs.mkdirSync(dir, { recursive: true });
    const png = Buffer.from(PNG_BASE64, 'base64');
    fs.writeFileSync(path.join(dir, 'demo.png'), png);

    const loaded = await loadImage('yibiao-asset://generated-images/demo.png', { baseDir: workspaceDir });
    assert.ok(loaded);
    assert.equal(loaded?.type, 'png');
    assert.deepEqual(loaded?.buffer, png);

    assert.deepEqual(describeImageSourceForLog('yibiao-asset://generated-images/demo.png'), {
      kind: 'asset',
      host: 'generated-images',
      extension: '.png',
    });
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('loadImage 对缺失配图、越界引用与无 baseDir 返回 null', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-export-images-'));
  try {
    assert.equal(await loadImage('yibiao-asset://generated-images/missing.png', { baseDir: workspaceDir }), null);
    assert.equal(await loadImage('yibiao-asset://generated-images/..%2F..%2Fsecret.png', { baseDir: workspaceDir }), null);
    assert.equal(await loadImage('yibiao-asset://generated-images/demo.png'), null);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});
