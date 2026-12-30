import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

const { remoteContentMediaRoutes, remoteContentRoutes } = await import('./remote-content');
const { verifyToken, signToken } = await import('../auth/middleware');
const { resetRemoteContentCache } = await import('../remote-content/service');
const { resetNoticeMediaInflight } = await import('../remote-content/mediaCache');

const originalFetch = globalThis.fetch;

function mockJsonResponse(payload: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response;
}

async function buildApp() {
  const app = Fastify();
  await app.register(async (protectedApp) => {
    protectedApp.addHook('onRequest', verifyToken);
    await protectedApp.register(remoteContentRoutes, { prefix: '/api' });
  });
  return app;
}

test('远端内容路由：未登录 401，登录用户可读公告/更新日志/资源', async (t) => {
  resetRemoteContentCache();
  const requestedUrls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('/notices/latest')) return mockJsonResponse({ code: 0, latestUpdatedAt: '2026-12-29 19:27:13' });
    if (url.includes('/changelogs/latest')) return mockJsonResponse({ code: 0, latestPublishedAt: '2026-12-23 21:40:03' });
    if (url.includes('/changelogs')) {
      return mockJsonResponse({ code: 0, changelogs: [{ version: '2.36.3', content: '- 修复', publishedAt: '2026-12-23 21:40:03' }] });
    }
    if (url.includes('/resources')) {
      return mockJsonResponse({ code: 0, resources: [{ id: 'r1', title: '安装包', tags: ['工具'], clickCount: 1 }] });
    }
    return mockJsonResponse({ code: 0, notices: [{ id: 'n1', title: '公告', content: '正文', noticeType: 'text', updatedAt: '2026-12-29 10:00:00' }] });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetRemoteContentCache();
  });

  const app = await buildApp();
  t.after(() => app.close());

  const unauthorized = await app.inject({ method: 'GET', url: '/api/remote-content/notices' });
  assert.equal(unauthorized.statusCode, 401);

  const token = signToken({ id: 7, username: 'normal', role: 'user' });
  const notices = await app.inject({
    method: 'GET',
    url: '/api/remote-content/notices',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(notices.statusCode, 200);
  assert.equal(notices.json().notices[0].title, '公告');
  assert.equal(notices.json().stale, false);

  const latest = await app.inject({
    method: 'GET',
    url: '/api/remote-content/notices/latest',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(latest.statusCode, 200);
  assert.equal(latest.json().latestUpdatedAt, '2026-12-29 19:27:13');

  const changelogs = await app.inject({
    method: 'GET',
    url: '/api/remote-content/changelogs',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(changelogs.statusCode, 200);
  assert.equal(changelogs.json().changelogs[0].version, '2.36.3');

  const resources = await app.inject({
    method: 'GET',
    url: '/api/remote-content/resources?q=%E5%AE%89%E8%A3%85%E5%8C%85',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(resources.statusCode, 200);
  assert.equal(resources.json().resources[0].title, '安装包');
  assert.ok(requestedUrls.some((url) => url.includes('/resources') && url.includes('q=')));
});

test('远端内容路由：上游不可用且无缓存时返回 502 可读错误', async (t) => {
  resetRemoteContentCache();
  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetRemoteContentCache();
  });

  const app = await buildApp();
  t.after(() => app.close());
  const token = signToken({ id: 7, username: 'normal', role: 'user' });
  const response = await app.inject({
    method: 'GET',
    url: '/api/remote-content/changelogs',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error, '远端内容服务暂不可用，请稍后重试');
});

test('远端内容路由：图片公告改写为带签名代理地址，代理端点缓存并返回图片字节', async (t) => {
  resetRemoteContentCache();
  resetNoticeMediaInflight();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notice-route-'));
  const previousDataDir = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dir;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/notices')) {
      return mockJsonResponse({
        code: 0,
        notices: [{
          id: 'image-1',
          title: '图片公告',
          noticeType: 'image',
          updatedAt: '2026-12-30 10:00:00',
          media: { kind: 'image', url: 'https://img.example/a.png', linkUrl: '', closeDelaySeconds: 0, openLinkOnClose: false },
        }],
      });
    }
    if (url === 'https://img.example/a.png') {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        arrayBuffer: async () => Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer,
      } as Response;
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetRemoteContentCache();
    resetNoticeMediaInflight();
    if (previousDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previousDataDir;
    void fs.rm(dir, { recursive: true, force: true });
  });
  const app = Fastify();
  await app.register(remoteContentMediaRoutes, { prefix: '/api' });
  await app.register(async (protectedApp) => {
    protectedApp.addHook('onRequest', verifyToken);
    await protectedApp.register(remoteContentRoutes, { prefix: '/api' });
  });
  t.after(() => app.close());

  const token = signToken({ id: 7, username: 'normal', role: 'user' });
  const notices = await app.inject({
    method: 'GET',
    url: '/api/remote-content/notices',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(notices.statusCode, 200);
  const mediaUrl = String(notices.json().notices[0].media.url || '');
  assert.match(mediaUrl, /^\/api\/remote-content\/notices\/image-1\/media\?token=/);

  const unauthorized = await app.inject({ method: 'GET', url: mediaUrl });
  assert.equal(unauthorized.statusCode, 200);
  assert.equal(unauthorized.headers['content-type'], 'image/png');
  assert.deepEqual([...unauthorized.rawPayload], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(unauthorized.headers['x-notice-media-cache'], 'miss');

  const cached = await app.inject({ method: 'GET', url: mediaUrl });
  assert.equal(cached.statusCode, 200);
  assert.equal(cached.headers['x-notice-media-cache'], 'hit');
  assert.equal(calls.filter((url) => url === 'https://img.example/a.png').length, 1);

  const badToken = await app.inject({
    method: 'GET',
    url: '/api/remote-content/notices/image-1/media?token=bad',
  });
  assert.equal(badToken.statusCode, 403);
  const missing = await app.inject({
    method: 'GET',
    url: '/api/remote-content/notices/unknown/media?token=bad',
  });
  assert.equal(missing.statusCode, 403);
});
