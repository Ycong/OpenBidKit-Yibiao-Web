import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildAssetUrl, parseAssetUrl, resolveAssetImagePath, saveGeneratedImage } from './assets';

test('saveGeneratedImage 落盘到 workspace/generated-images 并返回 yibiao-asset 引用', () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-assets-'));
  try {
    const saved = saveGeneratedImage(workspaceDir, Buffer.from([1, 2, 3, 4]));
    assert.match(saved.assetUrl, /^yibiao-asset:\/\/generated-images\//);
    assert.equal(path.dirname(saved.filePath), path.join(workspaceDir, 'generated-images'));
    assert.deepEqual(fs.readFileSync(saved.filePath), Buffer.from([1, 2, 3, 4]));
    assert.deepEqual(parseAssetUrl(saved.assetUrl), { bucket: 'generated-images', relativePath: saved.fileName });
    assert.equal(resolveAssetImagePath(workspaceDir, saved.assetUrl), saved.filePath);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('saveGeneratedImage 拒绝空内容', () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-assets-'));
  try {
    assert.throws(() => saveGeneratedImage(workspaceDir, Buffer.alloc(0)), /图片内容为空/);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('resolveAssetImagePath 解析合法引用并拒绝越界/未知目录', () => {
  const workspaceDir = '/tmp/yibiao-ws';
  assert.equal(
    resolveAssetImagePath(workspaceDir, 'yibiao-asset://generated-images/sub/a.png'),
    path.join(workspaceDir, 'generated-images', 'sub', 'a.png'),
  );
  assert.equal(
    resolveAssetImagePath(workspaceDir, buildAssetUrl('imported-images', 'b.jpg')),
    path.join(workspaceDir, 'imported-images', 'b.jpg'),
  );
  assert.equal(resolveAssetImagePath(workspaceDir, 'yibiao-asset://generated-images/..%2F..%2Fsecret.png'), null);
  assert.equal(resolveAssetImagePath(workspaceDir, 'yibiao-asset://unknown/a.png'), null);
  assert.equal(resolveAssetImagePath(workspaceDir, 'https://example.com/a.png'), null);
  assert.equal(resolveAssetImagePath('', 'yibiao-asset://generated-images/a.png'), null);
});
