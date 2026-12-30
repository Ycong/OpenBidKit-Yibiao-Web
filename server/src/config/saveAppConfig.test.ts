// saveAppConfig：profile 与扁平参数（output_token_limit/temperature/reasoning_effort）互相保持一致且持久化。
import assert from 'node:assert/strict';
import test from 'node:test';
import { saveAppConfig } from './store';
import { defaultConfig, normalizeConfig } from './normalize';

test('saveAppConfig：扁平参数覆盖生效，仅改 profile 时扁平字段同步', async () => {
  let stored = normalizeConfig({
    ...defaultConfig,
    text_model_provider: 'deepseek',
    output_token_limit: 64000,
    temperature_enabled: true,
    temperature: 0.2,
    reasoning_effort: 'medium',
  });
  const prisma = {
    appConfig: {
      upsert: async () => ({ data: stored }),
      update: async ({ data }: { data: any }) => {
        stored = data.data;
        return { data: stored };
      },
    },
    userConfig: {
      upsert: async () => ({ data: {} }),
    },
  };

  // 1) 扁平字段直接保存（管理员表单只改参数）应覆盖 profile 并持久化
  let result = await saveAppConfig(prisma as never, { output_token_limit: 40000, temperature: 0.6, reasoning_effort: 'low' });
  assert.equal(result.success, true);
  assert.equal(result.config.output_token_limit, 40000);
  assert.equal(result.config.temperature, 0.6);
  assert.equal(result.config.reasoning_effort, 'low');
  assert.equal(result.config.text_model_profiles.deepseek.output_token_limit, 40000);
  assert.equal(stored.output_token_limit, 40000);
  assert.equal(stored.temperature, 0.6);

  // 2) 只提交 profile 更新（无扁平字段）：扁平投影同步为新值
  result = await saveAppConfig(prisma as never, {
    text_model_profiles: {
      deepseek: { model_name: 'deepseek-chat', temperature_enabled: false, temperature: 0.9, output_token_limit: 33000, reasoning_effort: 'high' },
    },
  });
  assert.equal(result.config.text_model_profiles.deepseek.model_name, 'deepseek-chat');
  assert.equal(result.config.temperature_enabled, false);
  assert.equal(result.config.temperature, 0.9);
  assert.equal(result.config.output_token_limit, 33000);
  assert.equal(result.config.reasoning_effort, 'high');
  assert.equal(stored.temperature_enabled, false);
  assert.equal(stored.output_token_limit, 33000);
});
