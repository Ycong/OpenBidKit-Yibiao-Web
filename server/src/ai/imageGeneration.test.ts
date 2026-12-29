import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AI_IMAGE_STYLES,
  AI_IMAGE_STYLE_KEYS,
  buildImageStylePrompt,
  createGoogleImageRequestBody,
  createOpenAICompatibleImageRequestBody,
  getEffectiveImageModelConfig,
  getImageModelAvailability,
  imageExtensionFromMime,
  isAiImageStyle,
  normalizeImagePrompt,
  resolveConfiguredImageTier,
  resolveOpenAICompatibleImageSize,
  SUPPORTED_AI_IMAGE_PROVIDERS,
} from './imageGeneration';

test('AI_IMAGE_STYLES 提供 10 种画面形式，buildImageStylePrompt 追加风格与统一约束', () => {
  assert.equal(AI_IMAGE_STYLE_KEYS.length, 10);
  assert.equal(Object.keys(AI_IMAGE_STYLES).length, 10);
  assert.equal(isAiImageStyle('realistic_photo'), true);
  assert.equal(isAiImageStyle('unknown'), false);

  const withStyle = buildImageStylePrompt('机房内景', 'realistic_photo');
  assert.match(withStyle, /^机房内景\n\n画面采用专业写实摄影风格/);
  assert.match(withStyle, /避免出现品牌标识、水印、夸张营销元素和无关文字。$/);

  const withoutStyle = buildImageStylePrompt('机房内景');
  assert.equal(withoutStyle, '机房内景\n\n避免出现品牌标识、水印、夸张营销元素和无关文字。');
  assert.equal(buildImageStylePrompt('机房内景', 'bad-style'), withoutStyle);
});

test('normalizeImagePrompt 要求非空提示词并套用风格', () => {
  assert.throws(() => normalizeImagePrompt({ prompt: '  ' }), /生图提示词为空/);
  assert.match(normalizeImagePrompt({ prompt: '设备特写', style: 'product_shot' }), /设备产品特写摄影风格/);
});

test('resolveConfiguredImageTier 与 resolveOpenAICompatibleImageSize 按档位和画框映射', () => {
  assert.equal(resolveConfiguredImageTier('1024x1024'), '1K');
  assert.equal(resolveConfiguredImageTier('2048x2048'), '2K');
  assert.equal(resolveConfiguredImageTier('3840x2160'), '4K');

  const oneK = { image_size: '1024x1024', model_name: 'm' };
  assert.equal(resolveOpenAICompatibleImageSize('volcengine', oneK, 'wide'), '1248x832');
  assert.equal(resolveOpenAICompatibleImageSize('jinlong', oneK, 'square'), '1024x1024');
  assert.equal(resolveOpenAICompatibleImageSize('volcengine', oneK, 'tall'), '864x1152');
  assert.equal(resolveOpenAICompatibleImageSize('volcengine', oneK, 'panorama'), '1280x720');
  assert.equal(resolveOpenAICompatibleImageSize('volcengine', oneK), '1024x1024', '无画框时保持设置值');
  assert.equal(resolveOpenAICompatibleImageSize('custom', { image_size: '512x512' }, 'wide'), '512x512', 'custom 保持设置值');
  assert.equal(resolveOpenAICompatibleImageSize('volcengine', { image_size: '2048x2048' }, 'wide'), '2496x1664');

  const agnes20 = { image_size: '1024x1024', model_name: 'agnes-image-2.0-flash' };
  assert.equal(resolveOpenAICompatibleImageSize('agnes', agnes20, 'wide'), '1024x768');
  assert.equal(resolveOpenAICompatibleImageSize('agnes', { ...agnes20, model_name: 'agnes-image-2.1-flash' }, 'wide'), '1024x1024');
});

test('createOpenAICompatibleImageRequestBody 按服务商协议构造请求体', () => {
  const jinlong = createOpenAICompatibleImageRequestBody('jinlong', { model_name: 'img', image_size: '1024x1024', request_mode: 'normal' }, '画机房', 'wide');
  assert.deepEqual(jinlong, { model: 'img', prompt: '画机房', size: '1248x832', response_format: 'b64_json' });

  const volc = createOpenAICompatibleImageRequestBody('volcengine', { model_name: 'img', image_size: '1024x1024', request_mode: 'stream', image_watermark: false }, '画机房', 'square');
  assert.deepEqual(volc, { model: 'img', prompt: '画机房', size: '1024x1024', response_format: 'url', watermark: false, stream: true });

  const custom = createOpenAICompatibleImageRequestBody('custom', { model_name: 'img', image_size: '512x512', request_mode: 'normal' }, '画机房', 'wide');
  assert.equal(custom.response_format, 'url');
  assert.equal(custom.size, '512x512');
  assert.equal(custom.stream, undefined);

  const agnes21 = createOpenAICompatibleImageRequestBody('agnes', { model_name: 'agnes-image-2.1-flash', image_size: '2K', request_mode: 'normal' }, '画机房', 'wide');
  assert.equal(agnes21.ratio, '3:2');
  assert.equal(agnes21.size, '2K');
  assert.equal(agnes21.extra_body && (agnes21.extra_body as Record<string, unknown>).response_format, 'url');

  assert.throws(
    () => createOpenAICompatibleImageRequestBody('agnes', { model_name: 'agnes-image-2.0-flash', image_size: '1024x1024', request_mode: 'stream' }, 'x', 'wide'),
    /Agnes AI 生图仅支持普通请求/,
  );
  assert.throws(
    () => createOpenAICompatibleImageRequestBody('agnes', { model_name: 'agnes-image-2.0-flash', image_size: 'auto', request_mode: 'normal' }, 'x'),
    /不支持自动尺寸/,
  );
});

test('createGoogleImageRequestBody 按画框附带宽高比', () => {
  const body = createGoogleImageRequestBody('画机房', '2K', 'panorama');
  assert.deepEqual(body.generationConfig, {
    responseModalities: ['TEXT', 'IMAGE'],
    imageConfig: { imageSize: '2K', aspectRatio: '16:9' },
  });
  const noFrame = createGoogleImageRequestBody('画机房', '2K');
  assert.deepEqual((noFrame.generationConfig as Record<string, unknown>).imageConfig, { imageSize: '2K' });
});

test('getImageModelAvailability 按状态与服务商判断生图是否可用', () => {
  assert.equal(getImageModelAvailability({ image_model: { status: 'untested', provider: 'custom' } }).available, false);
  assert.match(getImageModelAvailability({ image_model: { status: 'untested', provider: 'custom' } }).message, /未测试可用/);

  const base = { status: 'available', provider: 'volcengine', api_key: 'k', model_name: 'm', base_url: 'https://api.example.com' };
  assert.equal(getImageModelAvailability({ image_model: base }).available, true);
  assert.equal(getImageModelAvailability({ image_model: { ...base, provider: 'comfyui' } }).available, false);
  assert.match(getImageModelAvailability({ image_model: { ...base, api_key: '' } }).message, /API Key/);
  assert.match(getImageModelAvailability({ image_model: { ...base, model_name: '' } }).message, /模型名称/);
  assert.match(getImageModelAvailability({ image_model: { ...base, base_url: '' } }).message, /Base URL/);

  const official = getEffectiveImageModelConfig({
    image_model: { ...base, provider: 'official', api_key: '' },
    text_model_profiles: { official: { api_key: 'official-key' } },
  });
  assert.equal(official.api_key, 'official-key');
  assert.ok(!(SUPPORTED_AI_IMAGE_PROVIDERS as readonly string[]).includes('comfyui'));
});

test('imageExtensionFromMime 映射常见图片类型', () => {
  assert.equal(imageExtensionFromMime('image/png'), 'png');
  assert.equal(imageExtensionFromMime('image/jpeg'), 'jpg');
  assert.equal(imageExtensionFromMime('image/webp'), 'webp');
  assert.equal(imageExtensionFromMime('image/gif'), 'gif');
  assert.equal(imageExtensionFromMime(''), 'png');
});
