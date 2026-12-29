import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

const { aiRoutes } = await import('./ai');
const { getAiService } = await import('../ai/service');

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64');

function pngMultipartBody(filename = '参考图.png'): { body: Buffer; contentType: string } {
  const boundary = `----openbidkit-ai-image-${Date.now()}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { body: Buffer.concat([head, TINY_PNG, tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

function buildApp() {
  const app = Fastify();
  const mockProjectOwner = new Map<number, number>([[7, 1], [8, 2]]);
  app.decorate('prisma', {
    project: {
      findUnique: async ({ where }: { where: { id: number } }) => {
        const ownerId = mockProjectOwner.get(where.id);
        return ownerId ? { ownerId } : null;
      },
    },
    appConfig: {
      upsert: async () => ({
        data: {
          text_model_provider: 'custom',
          text_model_profiles: {
            custom: {
              api_key: 'test-key',
              base_url: 'http://127.0.0.1:1/v1',
              model_name: 'test-vision',
              multimodal_enabled: true,
              context_length_limit: 400000,
              concurrency_limit: 10,
              request_mode: 'normal',
            },
          },
          multimodal_enabled: true,
        },
      }),
    },
    userConfig: {
      upsert: async ({ where }: { where: { userId: number } }) => ({
        data: where.userId === 2 ? { multimodal_enabled: false } : {},
      }),
    },
  });
  app.addHook('onRequest', async (req) => {
    const raw = req.headers['x-test-user'];
    const id = Number(Array.isArray(raw) ? raw[0] : raw) || 1;
    (req as unknown as { user: { id: number; username: string; role: string } }).user = { id, username: `user-${id}`, role: 'user' };
  });
  app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });
  app.register(aiRoutes, { prefix: '/api' });
  return app;
}

test('AI 路由：上传临时图片 → chat 解析为 local_image → 请求后自动清理', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-routes-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
  const ai = getAiService() as unknown as { chat: (config: unknown, request: any) => Promise<string> };
  const originalChat = ai.chat;
  let captured: any = null;
  ai.chat = async (_config, request) => {
    captured = request;
    return '图片已收到';
  };
  const app = buildApp();
  try {
    const multipartBody = pngMultipartBody();
    const upload = await app.inject({
      method: 'POST',
      url: '/api/ai/attachments',
      headers: { 'content-type': multipartBody.contentType, 'x-project-id': '7' },
      payload: multipartBody.body,
    });
    assert.equal(upload.statusCode, 200, upload.body);
    const attachment = upload.json().attachments[0];
    assert.ok(attachment.id);
    assert.equal(attachment.name, '参考图.png');
    assert.equal(attachment.mime, 'image/png');

    const chat = await app.inject({
      method: 'POST',
      url: '/api/ai/chat',
      headers: { 'x-project-id': '7' },
      payload: {
        messages: [
          { role: 'system', content: '规则' },
          { role: 'user', content: [{ type: 'text', text: '看图片' }, { type: 'attachment', id: attachment.id }] },
        ],
      },
    });
    assert.equal(chat.statusCode, 200, chat.body);
    assert.equal(chat.json().content, '图片已收到');
    const imagePart = captured.messages[1].content.find((part: any) => part.type === 'local_image');
    assert.ok(imagePart);
    assert.ok(imagePart.path.includes(path.join('tmp', 'ai-attachments', 'projects', '7')));
    await assert.rejects(fs.access(imagePart.path), /ENOENT/);

    // 同一附件已被消费；再次引用报 400。
    const replay = await app.inject({
      method: 'POST',
      url: '/api/ai/chat',
      headers: { 'x-project-id': '7' },
      payload: { messages: [{ role: 'user', content: [{ type: 'attachment', id: attachment.id }] }] },
    });
    assert.equal(replay.statusCode, 400);
    assert.match(replay.json().message, /图片附件不存在或已过期/);
  } finally {
    ai.chat = originalChat;
    await app.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('AI 路由：多模态开关关闭时拒绝上传；跨项目引用被拒绝', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-routes-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
  const app = buildApp();
  try {
    const multipartBody = pngMultipartBody();
    const disabled = await app.inject({
      method: 'POST',
      url: '/api/ai/attachments',
      headers: { 'content-type': multipartBody.contentType, 'x-test-user': '2' },
      payload: multipartBody.body,
    });
    assert.equal(disabled.statusCode, 400);
    assert.match(disabled.json().message, /未开启多模态/);

    const upload = await app.inject({
      method: 'POST',
      url: '/api/ai/attachments',
      headers: { 'content-type': multipartBody.contentType, 'x-project-id': '7' },
      payload: multipartBody.body,
    });
    const attachment = upload.json().attachments[0];
    // 用户 1 无权访问项目 8。
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/ai/chat',
      headers: { 'x-project-id': '8' },
      payload: { messages: [{ role: 'user', content: [{ type: 'attachment', id: attachment.id }] }] },
    });
    assert.equal(forbidden.statusCode, 403);

    const remove = await app.inject({
      method: 'DELETE',
      url: `/api/ai/attachments/${attachment.id}`,
      headers: { 'x-project-id': '7' },
    });
    assert.equal(remove.statusCode, 200);
  } finally {
    await app.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
