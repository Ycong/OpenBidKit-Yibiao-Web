import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  loadNoticeImage,
  proxiedNoticeMediaUrl,
  resetNoticeMediaInflight,
  signNoticeMediaToken,
  verifyNoticeMediaToken,
  withProxiedNoticeMedia,
} from './mediaCache';
import type { RemoteNotice } from './service';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

const imageNotice: RemoteNotice = {
  id: 'notice-image-1',
  clientNoticeId: 'client-1',
  title: '图片公告',
  content: '',
  noticeType: 'image',
  media: { kind: 'image', url: 'https://img.example/a.png', linkUrl: '', closeDelaySeconds: 0, openLinkOnClose: false },
  updatedAt: '2026-12-30 10:00:00',
};

test('公告图片令牌：签发/校验/防篡改与过期', () => {
  const now = 1_800_000_000_000;
  const token = signNoticeMediaToken('notice-image-1', now);
  assert.equal(verifyNoticeMediaToken(token, now + 1000), 'notice-image-1');
  assert.equal(verifyNoticeMediaToken(`${token}x`, now), '');
  assert.equal(verifyNoticeMediaToken(token.replace('.', 'x.'), now), '');
  assert.equal(verifyNoticeMediaToken(token, now + 8 * 24 * 60 * 60 * 1000), '');
  assert.equal(verifyNoticeMediaToken('not-a-token', now), '');
  assert.match(proxiedNoticeMediaUrl('notice-image-1', now), /^\/api\/remote-content\/notices\/notice-image-1\/media\?token=/);
});

test('公告图片代理映射：仅图片公告改写，文本/视频公告保持原样', () => {
  const proxied = withProxiedNoticeMedia(imageNotice, 1_800_000_000_000);
  assert.match(proxied.media?.url || '', /^\/api\/remote-content\/notices\/notice-image-1\/media\?token=/);
  assert.equal(proxied.media?.kind, 'image');
  const video: RemoteNotice = {
    ...imageNotice,
    id: 'video-1',
    media: { kind: 'video', url: 'https://img.example/a.mp4', linkUrl: '', closeDelaySeconds: 0, openLinkOnClose: false },
  };
  assert.equal(withProxiedNoticeMedia(video).media?.url, 'https://img.example/a.mp4');
  const text: RemoteNotice = { ...imageNotice, id: 'text-1', noticeType: 'text', content: '正文', media: null };
  assert.equal(withProxiedNoticeMedia(text).media, null);
});

test('公告图片缓存：首次下载落盘、二次命中缓存、URL 变化重下、非图片拒绝', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notice-media-test-'));
  resetNoticeMediaInflight();
  try {
    let calls = 0;
    const fetchImpl = (async (input: string | URL | Request) => {
      calls += 1;
      assert.equal(String(input), 'https://img.example/a.png');
      return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    }) as typeof fetch;
    const first = await loadNoticeImage(imageNotice, { fetchImpl, cacheRoot: dir });
    assert.equal(first.fromCache, false);
    assert.equal(first.contentType, 'image/png');
    assert.equal(first.buffer.length, 4);
    const second = await loadNoticeImage(imageNotice, { fetchImpl, cacheRoot: dir });
    assert.equal(second.fromCache, true);
    assert.equal(calls, 1);

    const updated: RemoteNotice = {
      ...imageNotice,
      media: { ...imageNotice.media!, url: 'https://img.example/b.png' },
    };
    const fetchUpdated = (async () => new Response(Buffer.from([1, 2, 3]), {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    })) as typeof fetch;
    const third = await loadNoticeImage(updated, { fetchImpl: fetchUpdated, cacheRoot: dir });
    assert.equal(third.fromCache, false);
    assert.equal(third.contentType, 'image/jpeg');

    await assert.rejects(
      () => loadNoticeImage({ ...imageNotice, id: 'bad-image' }, {
        cacheRoot: dir,
        fetchImpl: (async () => new Response('<html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })) as typeof fetch,
      }),
      /不是受支持的图片类型/,
    );
    await assert.rejects(
      () => loadNoticeImage({ ...imageNotice, id: 'text-only', media: null }, { cacheRoot: dir }),
      /没有可代理的图片/,
    );
  } finally {
    resetNoticeMediaInflight();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('公告图片缓存：并发请求只下载一次', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notice-media-race-'));
  resetNoticeMediaInflight();
  try {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetchImpl = (async () => {
      calls += 1;
      await gate;
      return new Response(Buffer.from([9, 8, 7]), {
        status: 200,
        headers: { 'content-type': 'image/webp' },
      });
    }) as typeof fetch;
    const first = loadNoticeImage(imageNotice, { fetchImpl, cacheRoot: dir });
    const second = loadNoticeImage(imageNotice, { fetchImpl, cacheRoot: dir });
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    const results = await Promise.all([first, second]);
    assert.equal(calls, 1);
    assert.equal(results[0].buffer.length, 3);
    assert.equal(results[1].buffer.length, 3);
  } finally {
    resetNoticeMediaInflight();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
