import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PREFIX_WARMUP_SETTLE_MS,
  commonMessagePrefix,
  getPromptPrefixCacheStats,
  recordPromptCacheUsage,
  resetPromptPrefixCacheStatsForTest,
  sharedPrefixMessages,
  warmPromptPrefix,
} from './promptPrefixCache';

test('sharedPrefixMessages 把公共材料单独放在一条 user 消息中', () => {
  const messages = sharedPrefixMessages('system', 'shared-input', 'item-input');
  assert.deepEqual(messages.map((m) => m.role), ['system', 'user', 'user']);
  assert.equal(messages[1].content, 'shared-input');
  assert.equal(messages[2].content, 'item-input');
  assert.deepEqual(sharedPrefixMessages('s', '', '').map((m) => m.role), ['system']);
});

test('warmPromptPrefix 发送 1 token 预热请求并等待落缓存', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const sleeps: number[] = [];
  const activities: string[] = [];
  const result = await warmPromptPrefix({
    aiService: {
      chat: async (request) => { calls.push(request); return ''; },
      getConfig: () => ({ text_model_provider: 'deepseek', model_name: 'deepseek-chat' }),
    },
    messages: sharedPrefixMessages('system', 'shared'),
    responseFormat: { type: 'json_object' },
    label: '正文公共材料',
    logTitle: '正文-预热',
    onActivity: (event) => { activities.push(event.message); },
    sleep: async (ms) => { sleeps.push(ms); },
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].output_token_limit, 1);
  assert.deepEqual(calls[0].response_format, { type: 'json_object' });
  assert.equal(calls[0].logTitle, '正文-预热');
  assert.deepEqual(sleeps, [PREFIX_WARMUP_SETTLE_MS]);
  assert.match(activities[0], /正在预热正文公共材料缓存/);
});

test('warmPromptPrefix 失败时安全降级并记录失败统计', async () => {
  resetPromptPrefixCacheStatsForTest();
  const activities: string[] = [];
  const result = await warmPromptPrefix({
    aiService: {
      chat: async () => { throw new Error('cache unsupported'); },
      getConfig: () => ({ text_model_provider: 'custom', model_name: 'm' }),
    },
    messages: sharedPrefixMessages('system', 'shared'),
    label: '公共材料',
    onActivity: (event) => { activities.push(event.message); },
    sleep: async () => {},
  });
  assert.equal(result.ok, false);
  assert.match(result.error || '', /cache unsupported/);
  assert.match(activities.at(-1) || '', /缓存预热失败，直接继续/);
  const stats = getPromptPrefixCacheStats();
  assert.equal(stats.warmupFailures, 1);
  assert.equal(stats.byProvider.custom.warmupFailures, 1);
});

test('warmPromptPrefix 已取消时不发请求', async () => {
  let called = 0;
  const controller = new AbortController();
  controller.abort();
  const result = await warmPromptPrefix({
    aiService: { chat: async () => { called += 1; return ''; } },
    messages: sharedPrefixMessages('system'),
    label: 'x',
    signal: controller.signal,
    sleep: async () => {},
  });
  assert.equal(called, 0);
  assert.equal(result.skipped, true);
});

test('commonMessagePrefix 取多组消息的最长公共前缀（含多模态）', () => {
  const multimodal = [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }];
  const lists = [
    [
      { role: 'system', content: 's' },
      { role: 'user', content: multimodal },
      { role: 'user', content: 'item-a' },
    ],
    [
      { role: 'system', content: 's' },
      { role: 'user', content: multimodal },
      { role: 'user', content: 'item-b' },
    ],
    [
      { role: 'system', content: 's' },
      { role: 'user', content: multimodal },
      { role: 'user', content: 'item-c' },
    ],
  ];
  const prefix = commonMessagePrefix(lists as any);
  assert.equal(prefix.length, 2);
  assert.equal(prefix[0].role, 'system');
  assert.deepEqual(prefix[1].content, multimodal);
  assert.equal(commonMessagePrefix([]).length, 0);
  assert.equal(commonMessagePrefix([[{ role: 'system', content: 's' }]]).length, 1);
});

test('缓存命中统计累计 prompt/cached token 并计算命中率', () => {
  resetPromptPrefixCacheStatsForTest();
  recordPromptCacheUsage({ provider: 'deepseek', model: 'm', usage: { prompt_tokens: 1000, cached_tokens: 800 } });
  recordPromptCacheUsage({ provider: 'deepseek', model: 'm', usage: { prompt_tokens: 1000, cached_tokens: 200 } });
  recordPromptCacheUsage({ provider: 'deepseek', model: 'm', usage: { prompt_tokens: 50, cached_tokens: 0 }, warmup: true });
  const stats = getPromptPrefixCacheStats();
  assert.equal(stats.requests, 2);
  assert.equal(stats.inputTokens, 2000);
  assert.equal(stats.cachedTokens, 1000);
  assert.equal(stats.hitRate, 0.5);
  assert.equal(stats.warmupRequests, 1);
  assert.equal(stats.byProvider.deepseek.cachedTokens, 1000);
});

test('供应商不返回缓存字段时命中为 0 且不抛错', () => {
  resetPromptPrefixCacheStatsForTest();
  recordPromptCacheUsage({ provider: 'custom', usage: { prompt_tokens: 500, cached_tokens: 0 } });
  const stats = getPromptPrefixCacheStats();
  assert.equal(stats.requests, 1);
  assert.equal(stats.cachedTokens, 0);
  assert.equal(stats.hitRate, 0);
});
