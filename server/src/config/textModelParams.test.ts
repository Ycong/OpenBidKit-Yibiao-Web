// P1-2 文本模型精细参数：配置归一化、请求体应用、模型信息探测。
import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeConfig } from './normalize';
import { fetchModelInfo } from './modelInfo';
import { createChatRequestBody } from '../ai/service';

test('normalizeConfig：输出上限/思考强度/温度参数默认值与归一化', () => {
  const defaults = normalizeConfig({});
  assert.equal(defaults.output_token_limit, 128000);
  assert.equal(defaults.reasoning_effort, '');
  assert.equal(defaults.temperature_enabled, false);
  assert.equal(defaults.temperature, 0.7);
  assert.equal(defaults.text_model_profiles.volcengine.output_token_limit, 128000);
  assert.equal(defaults.text_model_profiles.volcengine.temperature, 0.7);

  const custom = normalizeConfig({
    text_model_provider: 'deepseek',
    output_token_limit: '64000',
    reasoning_effort: ' high ',
    temperature_enabled: true,
    temperature: 0.3,
    text_model_profiles: {
      deepseek: { model_name: 'deepseek-chat', output_token_limit: 32000, temperature_enabled: true, temperature: 0.9, reasoning_effort: 'medium' },
    },
  });
  assert.equal(custom.output_token_limit, 64000);
  assert.equal(custom.reasoning_effort, 'high');
  assert.equal(custom.temperature_enabled, true);
  assert.equal(custom.temperature, 0.3);
  // 未提供扁平覆盖的其他 provider profile 保留自己的参数
  assert.equal(custom.text_model_profiles.deepseek.model_name, 'deepseek-chat');

  // 非法值回退默认
  const invalid = normalizeConfig({
    text_model_provider: 'deepseek',
    output_token_limit: -5,
    temperature: 3,
    temperature_enabled: 'false',
  });
  assert.equal(invalid.output_token_limit, 128000);
  assert.equal(invalid.temperature, 0.7);
  assert.equal(invalid.temperature_enabled, true); // Boolean('false') 与桌面一致
});

test('createChatRequestBody：应用 temperature/reasoning_effort/output_token_limit', () => {
  const baseConfig = {
    model_name: 'demo-model',
    output_token_limit: 64000,
    reasoning_effort: 'high',
    temperature_enabled: true,
    temperature: 0.2,
  };
  const body = createChatRequestBody(baseConfig, { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(body.model, 'demo-model');
  assert.equal(body.temperature, 0.2);
  assert.equal(body.reasoning_effort, 'high');
  assert.equal(body.max_completion_tokens, 64000);
  assert.equal(body.max_tokens, undefined);

  // 请求级 output_token_limit 优先（如前缀缓存预热=1）
  const warmup = createChatRequestBody(baseConfig, { messages: [], output_token_limit: 1 });
  assert.equal(warmup.max_completion_tokens, 1);
  assert.equal(warmup.max_tokens, undefined);

  // 关闭温度与空思考强度时不输出对应字段
  const plain = createChatRequestBody({ model_name: 'm', output_token_limit: 0, temperature_enabled: false, reasoning_effort: '' }, { messages: [] });
  assert.equal(plain.temperature, undefined);
  assert.equal(plain.reasoning_effort, undefined);
  assert.equal(plain.max_completion_tokens, undefined);
});

test('fetchModelInfo：查询参数、解析字段与缺省兜底', async () => {
  let requestedUrl = '';
  const result = await fetchModelInfo('deepseek-chat', async (url) => {
    requestedUrl = url;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        syncedAt: '2026-01-01T00:00:00.000Z',
        model: {
          reasoningEfforts: ['low', ' high ', ''],
          context: 128000.9,
          output: 8192,
          inputModalities: ['Text', 'IMAGE'],
          outputModalities: ['TEXT'],
          imageInputStatus: 'supported',
          temperatureStatus: 'weird',
          concurrencyLimit: 0,
          requestMode: 'normal',
          sourceCount: 2,
        },
      }),
    };
  });
  assert.match(requestedUrl, /modelName=deepseek-chat$/);
  assert.equal(result.success, true);
  assert.equal(result.modelName, 'deepseek-chat');
  assert.deepEqual(result.model?.reasoningEfforts, ['low', 'high']);
  assert.equal(result.model?.context, 128000);
  assert.equal(result.model?.output, 8192);
  assert.deepEqual(result.model?.inputModalities, ['text', 'image']);
  assert.equal(result.model?.temperatureStatus, 'unknown');
  assert.equal(result.model?.concurrencyLimit, 10);
  assert.equal(result.model?.requestMode, 'normal');
  assert.equal(result.model?.sourceCount, 2);

  // 空模型名不发请求
  const empty = await fetchModelInfo('  ', async () => {
    throw new Error('不应请求');
  });
  assert.equal(empty.success, false);
  assert.match(empty.message, /请先填写文本模型名称/);

  // 缓存中没有该模型
  const missing = await fetchModelInfo('unknown-model', async () => ({
    ok: true,
    status: 200,
    json: async () => ({ code: 0, model: null, syncedAt: '2026-01-01' }),
  }));
  assert.equal(missing.success, false);
  assert.match(missing.message, /未找到 unknown-model/);
  assert.equal(missing.model, null);

  // 上游失败抛错
  await assert.rejects(
    () => fetchModelInfo('m', async () => ({ ok: false, status: 503, json: async () => ({}) })),
    /获取模型信息失败：HTTP 503/,
  );
  await assert.rejects(
    () => fetchModelInfo('m', async () => ({ ok: true, status: 200, json: async () => ({ code: 1, message: '缓存不可用' }) })),
    /缓存不可用/,
  );
});
