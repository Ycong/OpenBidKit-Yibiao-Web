import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeSegmentedAiResults } from './segmentedAiResultMerger';

function fakeAiService() {
  const jsonRequests: any[] = [];
  const chatRequests: any[] = [];
  return {
    jsonRequests,
    chatRequests,
    aiService: {
      collectJsonResponse: async (request: any) => {
        jsonRequests.push(request);
        return { a: '甲', b: '乙' };
      },
      chat: async (request: any) => {
        chatRequests.push(request);
        return '合并后的 Markdown';
      },
      requestJson: async () => ({}),
      parseJsonResponseContent: async () => ({}),
      getConfig: () => ({}),
      listModels: async () => [],
    } as any,
  };
}

test('mergeSegmentedAiResults JSON 走 collectJsonResponse 并传递 schemaHint/校验器', async () => {
  const { aiService, jsonRequests, chatRequests } = fakeAiService();
  const validator = (parsed: any) => {
    if (parsed?.a !== '甲') throw new Error('a 必须为甲');
  };
  const result = await mergeSegmentedAiResults({
    aiService,
    segmentResults: [
      { segmentIndex: 1, totalSegments: 2, content: '{"a":"甲"}' },
      { segmentIndex: 2, totalSegments: 2, content: '{"b":"乙"}' },
    ],
    taskPrompt: '原始提取任务',
    output: 'json',
    systemPrompt: '系统提示',
    schemaHint: '{"a":"示例","b":"示例"}',
    jsonValidator: validator,
    taskLabel: '项目信息',
    logTitle: '测试合并',
  });

  assert.equal(jsonRequests.length, 1);
  assert.equal(chatRequests.length, 0);
  const request = jsonRequests[0];
  assert.equal(request.schemaHint, '{"a":"示例","b":"示例"}');
  assert.equal(request.validator, validator);
  assert.equal(request.response_format?.type, 'json_object');
  assert.equal(request.logTitle, '测试合并');
  assert.equal(result, JSON.stringify({ a: '甲', b: '乙' }, null, 2));
  assert.deepEqual(JSON.parse(result), { a: '甲', b: '乙' });
  const text = request.messages.map((message: any) => String(message.content || '')).join('\n');
  assert.match(text, /最终只返回一个 JSON 对象/);
  assert.match(text, /严格保持目标 JSON 格式中的全部键名与结构不变/);
  assert.match(text, /目标 JSON 格式：/);
  assert.ok(text.includes('{"a":"示例","b":"示例"}'));
  assert.throws(() => request.validator({ a: '乙', b: '乙' }), /a 必须为甲/);
});

test('mergeSegmentedAiResults Markdown 仍走 chat 且保留 temperature 0.1', async () => {
  const { aiService, jsonRequests, chatRequests } = fakeAiService();
  const result = await mergeSegmentedAiResults({
    aiService,
    segmentResults: [{ segmentIndex: 1, totalSegments: 1, content: '### 段一' }],
    taskPrompt: '原始汇总任务',
    output: 'markdown',
    systemPrompt: '系统提示',
    taskLabel: '汇总',
  });

  assert.equal(result, '合并后的 Markdown');
  assert.equal(jsonRequests.length, 0);
  assert.equal(chatRequests.length, 1);
  assert.equal(chatRequests[0].temperature, 0.1);
  assert.equal(chatRequests[0].response_format, undefined);
});
