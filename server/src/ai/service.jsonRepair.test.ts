import assert from 'node:assert/strict';
import test from 'node:test';
import { collectJsonResponseWithConfigForTest, parseOrRepairJsonResponseWithConfigForTest } from './service';

const config = { model_name: 'test-model', text_model_provider: 'test', request_mode: 'normal' };

test('collectJsonResponseWithConfig 修复请求携带从消息提取的目标 JSON 结构', async () => {
  const requests: any[] = [];
  const responses = ['{"wrong":1}', '{"project_name":"项目"}'];
  const result = await collectJsonResponseWithConfigForTest({}, config, {
    messages: [{ role: 'user', content: '请提取项目信息。\nJSON 格式：\n{"project_name":"项目名称"}' }],
    max_retries: 0,
    validator(value: any) {
      if (value?.project_name !== '项目') throw new Error('缺少 project_name');
    },
  }, async (_app: any, _config: any, request: any) => {
    requests.push(request);
    return responses.shift()!;
  });

  assert.equal(result.project_name, '项目');
  assert.equal(requests.length, 2);
  const repairText = requests[1].messages.map((message: any) => String(message.content || '')).join('\n');
  assert.match(repairText, /目标 JSON 结构与字段要求/);
  assert.match(repairText, /\{"project_name":"项目名称"\}/);
  assert.match(repairText, /严格按目标 JSON 结构修复/);
});

test('collectJsonResponseWithConfig 向自定义 repairMessagesBuilder 传递显式 schemaHint', async () => {
  let capturedContext: any = null;
  let chatCalls = 0;
  const result = await collectJsonResponseWithConfigForTest({}, config, {
    messages: [{ role: 'user', content: '原始请求' }],
    schemaHint: '{"ok":true}',
    max_retries: 0,
    repairMessagesBuilder(context: any) {
      capturedContext = context;
      return [{ role: 'user', content: `按此结构修复：${context.schemaHint}` }];
    },
    validator(value: any) {
      if (value?.ok !== true) throw new Error('需要 ok');
    },
  }, async (_app: any, _config: any, request: any) => {
    chatCalls += 1;
    if (chatCalls === 1) return '{bad';
    assert.match(String(request.messages[0].content), /按此结构修复：\{"ok":true\}/);
    return '{"ok":true}';
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(capturedContext.schemaHint, '{"ok":true}');
  assert.equal(capturedContext.progressLabel, 'JSON结果');
  assert.equal(chatCalls, 2);
});

test('parseOrRepairJsonResponseWithConfig 传递显式 schemaHint 并修复坏 JSON', async () => {
  let capturedContext: any = null;
  const requests: any[] = [];
  const result = await parseOrRepairJsonResponseWithConfigForTest({}, config, {
    messages: [{ role: 'user', content: '原始请求' }],
    schemaHint: '{"ok":true}',
    repairMessagesBuilder(context: any) {
      capturedContext = context;
      return [{ role: 'user', content: `按此结构修复：${context.schemaHint}` }];
    },
    validator(value: any) {
      if (value?.ok !== true) throw new Error('需要 ok');
    },
  }, '{bad', async (_app: any, _config: any, request: any) => {
    requests.push(request);
    return '{"ok":true}';
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(capturedContext.schemaHint, '{"ok":true}');
  assert.equal(requests.length, 1);
  assert.match(String(requests[0].messages[0].content), /按此结构修复：\{"ok":true\}/);
});

test('collectJsonResponseWithConfig 保持先 normalizer 后 validator 的兼容顺序', async () => {
  let chatCalls = 0;
  const result = await collectJsonResponseWithConfigForTest({}, config, {
    messages: [{ role: 'user', content: 'extract' }],
    normalizer(value: any) {
      return { ok: value?.value === 'x' };
    },
    validator(value: any) {
      if (value?.ok !== true) throw new Error('应校验 normalizer 的输出');
    },
  }, async () => {
    chatCalls += 1;
    return '{"value":"x"}';
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(chatCalls, 1);
});
