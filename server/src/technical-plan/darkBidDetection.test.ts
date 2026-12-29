import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectBidDarkMode } from './darkBidDetection';

test('暗标识别: 任一分段判定为暗标即返回 dark', async () => {
  let calls = 0;
  const result = await detectBidDarkMode('技术标采用暗标，不得出现投标人名称。', {
    getConfig: () => ({ context_length_limit: 400000 }),
    requestJson: async (request) => {
      calls += 1;
      const user = (request.messages as Array<{ role: string; content: string }>).find((item) => item.role === 'user');
      assert.match(String(user?.content), /技术标采用暗标/);
      return { is_dark_bid: true };
    },
  });
  assert.equal(result, 'dark');
  assert.equal(calls, 1);
});

test('暗标识别: 全部分段为否返回 bright', async () => {
  const result = await detectBidDarkMode('投标文件正本一份，副本四份，密封并加盖公章。', {
    getConfig: () => ({ context_length_limit: 400000 }),
    requestJson: async () => ({ is_dark_bid: false }),
  });
  assert.equal(result, 'bright');
});

test('暗标识别: 请求失败向上抛出，不静默当作明标', async () => {
  await assert.rejects(
    detectBidDarkMode('技术标正文采用宋体四号字。', {
      getConfig: () => ({ context_length_limit: 400000 }),
      requestJson: async () => { throw new Error('模型不可用'); },
    }),
    /模型不可用/,
  );
});
