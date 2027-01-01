import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRemoteContentUrl,
  getRemoteContentConfig,
  loadRemoteContent,
  normalizeChangelogsPayload,
  normalizeNoticesPayload,
  normalizeResourcesPayload,
  resetRemoteContentCache,
  type RemoteChangelog,
  type RemoteNotice,
  type RemoteResource,
} from './service';

const originalFetch = globalThis.fetch;
const originalNow = Date.now;

function mockJsonResponse(payload: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response;
}

test('远端内容配置：环境变量可覆盖，非法值回退默认渠道', (t) => {
  const previousBase = process.env.YIBIAO_REMOTE_CONTENT_BASE_URL;
  const previousProject = process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME;
  t.after(() => {
    if (previousBase === undefined) delete process.env.YIBIAO_REMOTE_CONTENT_BASE_URL;
    else process.env.YIBIAO_REMOTE_CONTENT_BASE_URL = previousBase;
    if (previousProject === undefined) delete process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME;
    else process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME = previousProject;
  });

  process.env.YIBIAO_REMOTE_CONTENT_BASE_URL = 'https://content.example.com/';
  process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME = 'yibiao-web';
  assert.deepEqual(getRemoteContentConfig(), {
    baseUrl: 'https://content.example.com',
    projectName: 'yibiao-web',
  });

  process.env.YIBIAO_REMOTE_CONTENT_BASE_URL = 'file:///etc/passwd';
  process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME = '../other';
  assert.deepEqual(getRemoteContentConfig(), {
    baseUrl: 'https://analytics.agnet.top',
    projectName: 'yibiao-client',
  });
});

test('远端内容地址：固定路径 + projectName，仅资源查询携带 q', (t) => {
  const previousBase = process.env.YIBIAO_REMOTE_CONTENT_BASE_URL;
  const previousProject = process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME;
  process.env.YIBIAO_REMOTE_CONTENT_BASE_URL = 'https://content.example.com';
  process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME = 'yibiao-web';
  t.after(() => {
    if (previousBase === undefined) delete process.env.YIBIAO_REMOTE_CONTENT_BASE_URL;
    else process.env.YIBIAO_REMOTE_CONTENT_BASE_URL = previousBase;
    if (previousProject === undefined) delete process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME;
    else process.env.YIBIAO_REMOTE_CONTENT_PROJECT_NAME = previousProject;
  });

  const noticeUrl = new URL(buildRemoteContentUrl('notices', 'ignored'));
  assert.equal(noticeUrl.pathname, '/notices');
  assert.equal(noticeUrl.searchParams.get('projectName'), 'yibiao-web');
  assert.equal(noticeUrl.searchParams.has('q'), false);

  const resourceUrl = new URL(buildRemoteContentUrl('resources', '  安装包  '));
  assert.equal(resourceUrl.pathname, '/resources');
  assert.equal(resourceUrl.searchParams.get('q'), '安装包');
});

test('公告清洗：保留文本/图片公告，过滤危险地址和空内容', () => {
  const notices = normalizeNoticesPayload({
    code: 0,
    notices: [
      {
        id: 'n1',
        clientNoticeId: 'c1',
        title: '维护通知',
        content: '**请勿使用**',
        noticeType: 'text',
        media: { kind: 'image', url: 'https://example.com/a.png' },
        updatedAt: '2026-12-29 10:00:00',
      },
      {
        id: 'n2',
        title: '图片公告',
        content: '',
        noticeType: 'image',
        media: {
          kind: 'image',
          url: 'https://example.com/b.png',
          linkUrl: 'javascript:alert(1)',
          closeDelaySeconds: 999,
          openLinkOnClose: true,
        },
        updatedAt: '2026-12-29 09:00:00',
      },
      { id: 'n3', title: '空公告', content: '', noticeType: 'text' },
      {
        id: 'n4',
        title: '危险媒体',
        content: '仅保留正文',
        noticeType: 'image',
        media: { kind: 'image', url: 'data:image/png;base64,abc' },
      },
    ],
  });

  assert.equal(notices.length, 3);
  assert.deepEqual(notices[0], {
    id: 'n1',
    clientNoticeId: 'c1',
    title: '维护通知',
    content: '**请勿使用**',
    noticeType: 'text',
    media: null,
    updatedAt: '2026-12-29 10:00:00',
  });
  assert.equal(notices[1].noticeType, 'image');
  assert.equal(notices[1].media?.url, 'https://example.com/b.png');
  assert.equal(notices[1].media?.linkUrl, '');
  assert.equal(notices[1].media?.closeDelaySeconds, 120);
  assert.equal(notices[1].media?.openLinkOnClose, true);
  assert.equal(notices[2].noticeType, 'text');
  assert.equal(notices[2].content, '仅保留正文');
});

test('更新日志与资源清洗：版本去 v、标签去重、点击数归一化', () => {
  const changelogs = normalizeChangelogsPayload({
    code: 0,
    changelogs: [
      { version: 'v2.36.3', content: '- 修复问题', publishedAt: '2026-12-23 21:40:03' },
      { version: '', content: '无版本' },
      { version: '2.36.2', content: '' },
    ],
  });
  assert.deepEqual(changelogs, [
    { version: '2.36.3', content: '- 修复问题', publishedAt: '2026-12-23 21:40:03' },
  ]);

  const resources = normalizeResourcesPayload({
    code: 0,
    resources: [
      {
        id: 'r1',
        title: '安装包',
        description: '下载入口',
        tags: ['工具', '工具', ' 安装包 '],
        modalContent: 'https://example.com/download',
        imageUrl: 'javascript:alert(1)',
        analyticsKey: 'r_abc',
        clickCount: '12',
      },
      { id: '', title: '无 ID' },
    ],
  });
  assert.deepEqual(resources, [
    {
      id: 'r1',
      title: '安装包',
      description: '下载入口',
      tags: ['工具', '安装包'],
      modalContent: 'https://example.com/download',
      imageUrl: '',
      analyticsKey: 'r_abc',
      clickCount: 12,
    },
  ]);

  assert.throws(() => normalizeNoticesPayload({ code: 1 }), /响应格式错误/);
  assert.throws(() => normalizeNoticesPayload({ code: 0, notices: null }), /公告响应格式错误/);
});

test('远端加载：成功缓存、上游失败回退旧缓存并标记 stale', async (t) => {
  resetRemoteContentCache();
  let now = 1_000_000_000;
  let requestCount = 0;
  Date.now = () => now;
  globalThis.fetch = (async () => {
    requestCount += 1;
    return mockJsonResponse({
      code: 0,
      notices: [{ id: 'n1', title: '公告', content: '正文', noticeType: 'text', updatedAt: '2026-12-29 10:00:00' }],
    });
  }) as typeof fetch;
  t.after(() => {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
    resetRemoteContentCache();
  });

  const first = await loadRemoteContent<RemoteNotice[]>('notices');
  assert.equal(first.stale, false);
  assert.equal(first.data.length, 1);

  const cached = await loadRemoteContent<RemoteNotice[]>('notices');
  assert.equal(cached.stale, false);
  assert.equal(requestCount, 1);

  now += 6 * 60 * 1000;
  globalThis.fetch = (async () => {
    requestCount += 1;
    throw new Error('network down');
  }) as typeof fetch;
  const stale = await loadRemoteContent<RemoteNotice[]>('notices');
  assert.equal(stale.stale, true);
  assert.equal(stale.data[0].title, '公告');
  assert.equal(requestCount, 2);

  // 失败冷却期内直接复用旧缓存，不再等待上游超时。
  const cachedAfterFailure = await loadRemoteContent<RemoteNotice[]>('notices');
  assert.equal(cachedAfterFailure.stale, true);
  assert.equal(requestCount, 2);
});

test('远端加载：无缓存失败抛错，资源查询透传并独立缓存', async (t) => {
  resetRemoteContentCache();
  const requestedUrls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('/changelogs')) throw new Error('network down');
    return mockJsonResponse({ code: 0, resources: [{ id: 'r1', title: '资源' }] });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetRemoteContentCache();
  });

  const result = await loadRemoteContent<RemoteResource[]>('resources', ' 安装包 ');
  assert.equal(result.data[0].title, '资源');
  assert.equal(new URL(requestedUrls[0]).searchParams.get('q'), '安装包');

  await assert.rejects(() => loadRemoteContent<RemoteChangelog[]>('changelogs'), /network down/);
});
