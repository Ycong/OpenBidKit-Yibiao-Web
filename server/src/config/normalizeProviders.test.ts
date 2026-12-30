import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultConfig, normalizeConfig } from './normalize';

test('默认配置不再落到已移除的服务商', () => {
  assert.equal(defaultConfig.text_model_provider, 'deepseek');
  assert.equal(defaultConfig.image_model.provider, 'volcengine');
  assert.equal(Object.hasOwn(defaultConfig.text_model_profiles, 'jinlong'), false);
  assert.equal(Object.hasOwn(defaultConfig.text_model_profiles, 'agnes'), false);
  assert.equal(Object.hasOwn(defaultConfig.image_model_profiles, 'jinlong'), false);
  assert.equal(Object.hasOwn(defaultConfig.image_model_profiles, 'agnes'), false);
});

test('旧金龙/Agnes 文本配置迁移到自定义并保留地址、密钥与模型', () => {
  const normalized = normalizeConfig({
    text_model_provider: 'jinlong',
    api_key: 'text-key',
    base_url: 'https://legacy.example/v1',
    model_name: 'legacy-model',
  });
  assert.equal(normalized.text_model_provider, 'custom');
  assert.equal(normalized.text_model_profiles.custom.base_url, 'https://legacy.example/v1');
  assert.equal(normalized.text_model_profiles.custom.api_key, 'text-key');
  assert.equal(normalized.text_model_profiles.custom.model_name, 'legacy-model');
});

test('旧 Agnes 生图配置迁移到自定义并保留配置', () => {
  const normalized = normalizeConfig({
    image_model: {
      provider: 'agnes',
      api_key: 'image-key',
      base_url: 'https://legacy-image.example/v1',
      model_name: 'legacy-image-model',
      image_size: '1024x1024',
      request_mode: 'normal',
    },
  });
  assert.equal(normalized.image_model.provider, 'custom');
  assert.equal(normalized.image_model.base_url, 'https://legacy-image.example/v1');
  assert.equal(normalized.image_model.api_key, 'image-key');
  assert.equal(normalized.image_model.model_name, 'legacy-image-model');
  assert.equal(normalized.image_model_profiles.custom.provider, 'custom');
});

test('activeProjectId 透传在配置归一化结果中', () => {
  assert.equal(normalizeConfig({ activeProjectId: 24 }).activeProjectId, 24);
  assert.equal(normalizeConfig({}).activeProjectId, null);
});
