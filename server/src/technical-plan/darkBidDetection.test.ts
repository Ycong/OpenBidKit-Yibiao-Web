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
      const system = (request.messages as Array<{ role: string; content: string }>).find((item) => item.role === 'system');
      assert.match(String(system?.content), /JSON 格式：\{"is_dark_bid":false\}/);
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

test('暗标识别: 配置 Jev 时优先使用 Noul 概率，命中暗标不再调用文本模型', async () => {
  let textCalls = 0;
  let jevCalls = 0;
  const result = await detectBidDarkMode('技术标采用暗标。', {
    getConfig: () => ({ context_length_limit: 400000, jev_api_key: 'jev-key' }),
    requestJevNoul: async (request) => {
      jevCalls += 1;
      assert.equal(request.baseUrl, 'https://api.typesafe.ai/v1/systemone');
      assert.equal(request.modelName, 'jev-latest');
      assert.equal((request.question as { instructions?: string }).instructions?.includes('暗标'), true);
      return 0.93;
    },
    requestJson: async () => { textCalls += 1; return { is_dark_bid: false }; },
  });
  assert.equal(result, 'dark');
  assert.equal(jevCalls, 1);
  assert.equal(textCalls, 0);
});

test('暗标识别: Jev 判定为否且全部成功时直接返回 bright', async () => {
  let textCalls = 0;
  const result = await detectBidDarkMode('投标文件加盖公章。', {
    getConfig: () => ({ context_length_limit: 400000, jev_api_key: 'jev-key' }),
    requestJevNoul: async () => 0.08,
    requestJson: async () => { textCalls += 1; return { is_dark_bid: true }; },
  });
  assert.equal(result, 'bright');
  assert.equal(textCalls, 0);
});

test('暗标识别: Jev 失败或返回非法概率的段落改由文本模型判定', async () => {
  let textInput = '';
  const result = await detectBidDarkMode('技术标正文采用宋体四号字。', {
    getConfig: () => ({ context_length_limit: 400000, jev_api_key: 'jev-key' }),
    requestJevNoul: async () => { throw new Error('Jev 不可用'); },
    requestJson: async (request) => {
      const user = (request.messages as Array<{ role: string; content: string }>).find((item) => item.role === 'user');
      textInput = String(user?.content || '');
      return { is_dark_bid: true };
    },
  });
  assert.equal(result, 'dark');
  assert.match(textInput, /技术标正文采用宋体四号字/);
});
