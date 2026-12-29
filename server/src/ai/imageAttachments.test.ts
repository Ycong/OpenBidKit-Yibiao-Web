import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  AI_IMAGE_MAX_BYTES,
  AI_IMAGE_MAX_COUNT,
  cleanupExpiredAiImageAttachments,
  collectAttachmentPartIds,
  deleteAiImageAttachments,
  injectImageAttachmentMessage,
  materializeAttachmentParts,
  resolveAiImageAttachments,
  saveAiImageAttachments,
  type AiImageAttachmentScope,
  type AiImageUpload,
} from './imageAttachments';
import { prepareMultimodalMessages } from './imageInput';

let tempDir = '';
let scope: AiImageAttachmentScope;

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-ai-attachments-test-'));
  scope = { kind: 'project', id: 7, dataDir: tempDir };
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64');

function pngUpload(name: string): AiImageUpload {
  return { filename: name, mimetype: 'image/png', buffer: TINY_PNG };
}

test('图片附件：无图消息原样返回，不触碰磁盘', async () => {
  const messages = [
    { role: 'system', content: '系统规则' },
    { role: 'user', content: '纯文本问题' },
  ];
  assert.deepEqual(collectAttachmentPartIds(messages), []);
  const materialized = await materializeAttachmentParts(scope, messages);
  assert.equal(materialized.messages, messages);
  assert.deepEqual(materialized.attachmentIds, []);
});

test('图片附件：多图上传后转换为 local_image 内容块，并可删除清理', async () => {
  const saved = await saveAiImageAttachments(scope, [pngUpload('参考一.png'), pngUpload('参考二.png')]);
  assert.equal(saved.length, 2);
  assert.equal(new Set(saved.map((item) => item.id)).size, 2);
  assert.ok(saved.every((item) => item.mime === 'image/png' && item.size === TINY_PNG.length));

  const messages = [
    { role: 'system', content: '规则' },
    {
      role: 'user',
      content: [
        { type: 'text', text: '结合图片生成正文' },
        { type: 'attachment', id: saved[0].id },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'text', text: '再看第二张' }, { type: 'attachment', id: saved[1].id, detail: 'high' }],
    },
  ];
  assert.deepEqual(collectAttachmentPartIds(messages), saved.map((item) => item.id));
  const materialized = await materializeAttachmentParts(scope, messages);
  assert.deepEqual(materialized.attachmentIds, saved.map((item) => item.id));
  const next = materialized.messages as any[];
  assert.equal(next[0].content, '规则');
  const firstImage = next[1].content.find((part: any) => part.type === 'local_image');
  assert.ok(firstImage);
  assert.ok(firstImage.path.endsWith('.png'));
  assert.equal(next[1].content.find((part: any) => part.type === 'attachment'), undefined);
  assert.equal(next[2].content[1].detail, 'high');

  const resolved = await resolveAiImageAttachments(scope, saved.map((item) => item.id));
  assert.equal(resolved.length, 2);
  await deleteAiImageAttachments(scope, saved.map((item) => item.id));
  await assert.rejects(resolveAiImageAttachments(scope, saved.map((item) => item.id)), /不存在或已过期/);
});

test('图片附件：同一用户消息内多张图片可一起转换为 image_url 内容块', async () => {
  const saved = await saveAiImageAttachments(scope, [pngUpload('多图一.png'), pngUpload('多图二.png')]);
  const materialized = await materializeAttachmentParts(scope, [
    { role: 'system', content: '规则' },
    {
      role: 'user',
      content: [
        { type: 'text', text: '结合两张图说明' },
        ...saved.map((item) => ({ type: 'attachment', id: item.id })),
      ],
    },
  ]);
  const prepared = await prepareMultimodalMessages({ multimodal_enabled: true }, materialized.messages);
  assert.equal(prepared[0].role, 'system');
  const imageParts = prepared[1].content.filter((part: any) => part.type === 'image_url');
  assert.equal(imageParts.length, 2);
  assert.ok(imageParts.every((part: any) => /^data:image\/jpeg;base64,/.test(part.image_url.url)));
  assert.equal(prepared[1].content.find((part: any) => part.type === 'local_image'), undefined);
  await deleteAiImageAttachments(scope, saved.map((item) => item.id));
});

test('图片附件：超过数量上限时报错', async () => {
  const uploads = Array.from({ length: AI_IMAGE_MAX_COUNT + 1 }, (_, index) => pngUpload(`图${index + 1}.png`));
  await assert.rejects(saveAiImageAttachments(scope, uploads), /最多上传 6 张图片/);
});

test('图片附件：非法类型（含 SVG）报错', async () => {
  await assert.rejects(
    saveAiImageAttachments(scope, [{ filename: 'vector.svg', mimetype: 'image/svg+xml', buffer: Buffer.from('<svg/>') }]),
    /不支持的图片格式/,
  );
  await assert.rejects(
    saveAiImageAttachments(scope, [{ filename: 'note.txt', mimetype: 'text/plain', buffer: Buffer.from('hello') }]),
    /不支持的图片格式/,
  );
});

test('图片附件：超过单张大小上限时报错', async () => {
  const big = Buffer.alloc(AI_IMAGE_MAX_BYTES + 1, 1);
  await assert.rejects(
    saveAiImageAttachments(scope, [{ filename: 'big.png', mimetype: 'image/png', buffer: big }]),
    /不能超过 10MB/,
  );
});

test('图片附件：按项目/用户作用域隔离，跨作用域不可解析', async () => {
  const saved = await saveAiImageAttachments(scope, [pngUpload('隔离图.png')]);
  await assert.rejects(
    resolveAiImageAttachments({ kind: 'project', id: 8, dataDir: tempDir }, [saved[0].id]),
    /不存在或已过期/,
  );
  await assert.rejects(
    resolveAiImageAttachments({ kind: 'user', id: 7, dataDir: tempDir }, [saved[0].id]),
    /不存在或已过期/,
  );
  await deleteAiImageAttachments(scope, [saved[0].id]);
});

test('图片附件：正文消息注入到最后一条用户指令之前', async () => {
  const saved = await saveAiImageAttachments(scope, [pngUpload('参考图.png')]);
  const resolved = await resolveAiImageAttachments(scope, [saved[0].id]);
  const injected = injectImageAttachmentMessage([
    { role: 'system', content: '规则' },
    { role: 'user', content: '章节资料' },
    { role: 'user', content: '请生成正文' },
  ], resolved);
  assert.equal(injected.length, 4);
  assert.equal(injected[1].content, '章节资料');
  assert.equal(injected[3].content, '请生成正文');
  assert.equal(injected[2].role, 'user');
  assert.equal(injected[2].content[0].type, 'text');
  assert.match(injected[2].content[0].text, /1 张参考图片/);
  assert.equal(injected[2].content[1].type, 'local_image');
  assert.equal(injected[2].content[1].detail, 'high');
  await deleteAiImageAttachments(scope, [saved[0].id]);
});

test('图片附件：TTL 清理会移除过期文件', async () => {
  const saved = await saveAiImageAttachments(scope, [pngUpload('过期图.png')]);
  const dir = path.join(tempDir, 'tmp', 'ai-attachments', 'projects', String(scope.id));
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
  for (const name of await fs.readdir(dir)) await fs.utimes(path.join(dir, name), old, old);
  await cleanupExpiredAiImageAttachments(scope, Date.now(), 60 * 1000);
  assert.deepEqual(await fs.readdir(dir), []);
  assert.equal(saved.length, 1);
});
