import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_JEV_BASE_URL, DEFAULT_JEV_MODEL_NAME, normalizeConfig } from './normalize';
import { redactSecrets } from './store';

test('配置归一化：Jev 字段默认值与显式值', () => {
  const defaults = normalizeConfig({});
  assert.equal(defaults.jev_base_url, DEFAULT_JEV_BASE_URL);
  assert.equal(defaults.jev_model_name, DEFAULT_JEV_MODEL_NAME);
  assert.equal(defaults.jev_api_key, '');

  const configured = normalizeConfig({
    jev_base_url: ' https://jev.example/v1 ',
    jev_model_name: ' jev-custom ',
    jev_api_key: ' secret ',
  });
  assert.equal(configured.jev_base_url, 'https://jev.example/v1');
  assert.equal(configured.jev_model_name, 'jev-custom');
  assert.equal(configured.jev_api_key, 'secret');
});

test('非管理员脱敏会清空 Jev API Key 与文本/生图 Key', () => {
  const redacted = redactSecrets(normalizeConfig({
    api_key: 'text-key',
    jev_api_key: 'jev-key',
    text_model_profiles: {
      custom: { api_key: 'profile-key' },
    },
    image_model: { api_key: 'image-key' },
  }));
  assert.equal(redacted.api_key, '');
  assert.equal(redacted.jev_api_key, '');
  assert.equal(redacted.text_model_profiles.custom.api_key, '');
  assert.equal(redacted.image_model.api_key, '');
  // 非密钥字段保留
  assert.equal(redacted.jev_base_url, DEFAULT_JEV_BASE_URL);
  assert.equal(redacted.jev_model_name, DEFAULT_JEV_MODEL_NAME);
});
