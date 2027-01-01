import assert from 'node:assert/strict';
import test from 'node:test';
import { isRemoteContentUnread, latestTimestamp } from './remote-content-unread';

test('未读判断：仅当最新时间晚于已读时间，空值不产生未读', () => {
  assert.equal(isRemoteContentUnread('2026-12-29 19:27:13', ''), true);
  assert.equal(isRemoteContentUnread('2026-12-29 19:27:13', '2026-12-29 19:27:13'), false);
  assert.equal(isRemoteContentUnread('2026-12-29 19:27:13', '2026-12-30 00:00:00'), false);
  assert.equal(isRemoteContentUnread('', '2026-12-29 19:27:13'), false);
});

test('取列表最新时间：兼容空列表与缺失时间', () => {
  assert.equal(latestTimestamp([]), '');
  assert.equal(latestTimestamp([undefined, null, '']), '');
  assert.equal(
    latestTimestamp(['2026-12-29 10:00:00', '2026-12-30 08:00:00', '2026-12-28 09:00:00']),
    '2026-12-30 08:00:00',
  );
});
