import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { prepareMultimodalMessages } from './imageInput';

let tempDir = '';

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-multimodal-test-'));
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64');

test('multimodal: 合并 system 消息并保留普通用户消息', async () => {
  const messages = await prepareMultimodalMessages({ multimodal_enabled: false }, [
    { role: 'system', content: '规则一' },
    { role: 'user', content: '问题' },
    { role: 'system', content: '规则二' },
  ]);
  assert.deepEqual(messages, [
    { role: 'system', content: '规则一\n\n规则二' },
    { role: 'user', content: '问题' },
  ]);
});

test('multimodal: 未开启多模态时拒绝图片请求', async () => {
  await assert.rejects(
    prepareMultimodalMessages({ multimodal_enabled: false }, [
      { role: 'user', content: [{ type: 'text', text: '看图片' }, { type: 'local_image', path: path.join(tempDir, 'missing.png') }] },
    ]),
    /未开启多模态/,
  );
});

test('multimodal: 本地图片转 JPEG Data URL，并合并 system 消息', async () => {
  const file = path.join(tempDir, 'tiny.png');
  await fs.writeFile(file, TINY_PNG);
  const messages = await prepareMultimodalMessages({ multimodal_enabled: true }, [
    { role: 'system', content: '规则' },
    { role: 'user', content: [{ type: 'text', text: '看图片' }, { type: 'local_image', path: file }] },
  ]);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  const imagePart = messages[1].content.find((part: any) => part.type === 'image_url');
  assert.ok(imagePart);
  assert.match(imagePart.image_url.url, /^data:image\/jpeg;base64,/);
  assert.equal(messages[1].content.find((part: any) => part.type === 'local_image'), undefined);
});

test('multimodal: 不支持的图片扩展名报错', async () => {
  const file = path.join(tempDir, 'tiny.tiff');
  await fs.writeFile(file, TINY_PNG);
  await assert.rejects(
    prepareMultimodalMessages({ multimodal_enabled: true }, [
      { role: 'user', content: [{ type: 'local_image', path: file }] },
    ]),
    /不支持的图片格式/,
  );
});
