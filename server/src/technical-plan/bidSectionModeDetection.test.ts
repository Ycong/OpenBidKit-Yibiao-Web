import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectBidSectionMode,
  normalizeJevProbability,
  normalizeSectionModeAnswer,
  resolveJevConfig,
  splitJevSegments,
  type BidSectionModeAiService,
} from './bidSectionModeDetection';

delete process.env.JEV_API_KEY;

const MULTI_TEXT = '本项目共划分为两个标段：一标段：设备采购；二标段：安装调试。';
const SINGLE_TEXT = '本项目不划分标段，仅有一个投标范围。';

function fakeAi(options: {
  config?: Record<string, unknown>;
  jev?: (request: Record<string, unknown>) => Promise<unknown>;
  text?: (request: Record<string, unknown>) => Promise<unknown>;
} = {}): BidSectionModeAiService & {
  jevCalls: Record<string, unknown>[];
  textCalls: Record<string, unknown>[];
} {
  const jevCalls: Record<string, unknown>[] = [];
  const textCalls: Record<string, unknown>[] = [];
  return {
    jevCalls,
    textCalls,
    getConfig: () => options.config || {},
    ...(options.jev
      ? {
          requestJevNoul: (request: Record<string, unknown>) => {
            jevCalls.push(request);
            return options.jev!(request);
          },
        }
      : {}),
    ...(options.text
      ? {
          requestJson: (request: Record<string, unknown>) => {
            textCalls.push(request);
            return options.text!(request);
          },
        }
      : {}),
  };
}

test('Jev 概率达到 0.5 即判为多标段，且不再调用普通文本模型', async () => {
  const ai = fakeAi({
    config: { jev_api_key: 'jev-key' },
    jev: async () => 0.82,
    text: async () => {
      throw new Error('不应调用文本模型');
    },
  });
  const result = await detectBidSectionMode(MULTI_TEXT, ai);
  assert.equal(result.mode, 'multiple');
  assert.equal(result.source, 'jev');
  assert.equal(ai.jevCalls.length, 1);
  assert.equal(ai.textCalls.length, 0);
  assert.equal(ai.jevCalls[0].apiKey, 'jev-key');
  assert.equal(ai.jevCalls[0].modelName, 'jev-latest');
  assert.equal(ai.jevCalls[0].state, MULTI_TEXT);
  // 请求体中的问题类型由 AI 服务补 type:noul，这里校验判定文案沿用桌面。
  assert.match(String((ai.jevCalls[0].question as { instructions?: string }).instructions), /两个或以上独立的投标范围/);
  assert.equal(result.deterministic.hasMultiple, true);
});

test('Jev 有效低概率判为单标段，不调用普通文本模型', async () => {
  const ai = fakeAi({
    config: { jev_api_key: 'jev-key' },
    jev: async () => 0.12,
    text: async () => {
      throw new Error('不应调用文本模型');
    },
  });
  const result = await detectBidSectionMode(MULTI_TEXT, ai);
  assert.equal(result.mode, 'single');
  assert.equal(result.source, 'jev');
  assert.equal(ai.jevCalls.length, 1);
  assert.equal(ai.textCalls.length, 0);
});

test('Jev 请求失败时由普通文本模型接手，并返回多标段', async () => {
  const ai = fakeAi({
    config: { jev_api_key: 'jev-key' },
    jev: async () => {
      throw new Error('Jev 请求失败（HTTP 503）');
    },
    text: async () => ({ has_multiple: true }),
  });
  const result = await detectBidSectionMode(MULTI_TEXT, ai);
  assert.equal(result.mode, 'multiple');
  assert.equal(result.source, 'jev+ai');
  assert.equal(ai.jevCalls.length, 1);
  assert.equal(ai.textCalls.length, 1);
  assert.equal((ai.textCalls[0].messages as Array<{ content: string }>)[1].content, MULTI_TEXT);
  assert.match(String((ai.textCalls[0].messages as Array<{ role: string; content: string }>)[0].content), /JSON 格式：\{"has_multiple":false\}/);
  assert.ok(result.warnings.some((warning) => /Jev 第 1\/1 段请求失败/.test(warning)));
});

test('Jev 返回非法概率视为失败并交给文本模型', async () => {
  const ai = fakeAi({
    config: { jev_api_key: 'jev-key' },
    jev: async () => 'high',
    text: async () => ({ has_multiple: false }),
  });
  const result = await detectBidSectionMode(SINGLE_TEXT, ai);
  assert.equal(result.mode, 'single');
  assert.equal(result.source, 'jev+ai');
  assert.equal(ai.textCalls.length, 1);
  assert.ok(result.warnings.some((warning) => /未返回有效概率/.test(warning)));
});

test('未配置 Jev 时使用普通文本模型判定单标段', async () => {
  const ai = fakeAi({ config: {}, text: async () => ({ has_multiple: false }) });
  const result = await detectBidSectionMode(SINGLE_TEXT, ai);
  assert.equal(result.mode, 'single');
  assert.equal(result.source, 'ai');
  assert.equal(ai.textCalls.length, 1);
  assert.equal((ai.textCalls[0].messages as Array<{ role: string }>)[0].role, 'system');
});

test('文本模型返回 has_multiple 字符串时规范化为布尔值', async () => {
  const ai = fakeAi({ config: {}, text: async () => ({ has_multiple: 'True' }) });
  const result = await detectBidSectionMode(SINGLE_TEXT, ai);
  assert.equal(result.mode, 'multiple');
  assert.equal(result.source, 'ai');
});

test('文本模型返回非法值或失败时回退确定性正则（多标段）', async () => {
  const ai = fakeAi({ config: {}, text: async () => ({ has_multiple: 'maybe' }) });
  const result = await detectBidSectionMode(MULTI_TEXT, ai);
  assert.equal(result.mode, 'multiple');
  assert.equal(result.source, 'regex');
  assert.ok(result.warnings.some((warning) => /非法/.test(warning)));
  assert.ok(result.warnings.some((warning) => /回退本地确定性规则/.test(warning)));
  assert.equal(result.deterministic.hasMultiple, true);
  assert.equal(result.deterministic.totalDeclared, 2);
});

test('文本模型请求抛错时回退确定性正则（单标段）', async () => {
  const ai = fakeAi({
    config: {},
    text: async () => {
      throw new Error('请先在设置中配置文本模型 Base URL');
    },
  });
  const result = await detectBidSectionMode(SINGLE_TEXT, ai);
  assert.equal(result.mode, 'single');
  assert.equal(result.source, 'regex');
  assert.ok(result.warnings.some((warning) => /请求失败/.test(warning)));
});

test('没有任何 AI 服务时回退确定性正则，不抛出异常', async () => {
  const result = await detectBidSectionMode(MULTI_TEXT, {});
  assert.equal(result.mode, 'multiple');
  assert.equal(result.source, 'regex');
  assert.ok(result.warnings.some((warning) => /未配置可用的标段识别 AI/.test(warning)));
});

test('空白原文直接返回单标段且不调用 AI', async () => {
  const ai = fakeAi({
    config: { jev_api_key: 'jev-key' },
    jev: async () => 0.9,
    text: async () => ({ has_multiple: true }),
  });
  const result = await detectBidSectionMode('   \n ', ai);
  assert.equal(result.mode, 'single');
  assert.equal(result.source, 'regex');
  assert.equal(ai.jevCalls.length, 0);
  assert.equal(ai.textCalls.length, 0);
});

test('Jev 分段不重叠、不截断中文，长度符合字符上限', () => {
  const text = '一二三四五六七八九十'.repeat(5); // 50 个字符
  const segments = splitJevSegments(text, 20);
  assert.equal(segments.join(''), text);
  assert.deepEqual(segments.map((segment) => segment.length), [20, 20, 10]);
  assert.deepEqual(splitJevSegments('短文本', 20), ['短文本']);
});

test('Jev 配置优先取显式字段并带桌面默认值', () => {
  const config = resolveJevConfig({ jev_api_key: ' k ', jev_base_url: ' https://jev.example/v1 ', jev_model_name: ' my-model ' });
  assert.deepEqual(config, { baseUrl: 'https://jev.example/v1', modelName: 'my-model', apiKey: 'k' });
  const defaults = resolveJevConfig({});
  assert.equal(defaults.baseUrl, 'https://api.typesafe.ai/v1/systemone');
  assert.equal(defaults.modelName, 'jev-latest');
  assert.equal(defaults.apiKey, '');
});

test('规范化函数拒绝非法答案与概率', () => {
  assert.equal(normalizeSectionModeAnswer(true), true);
  assert.equal(normalizeSectionModeAnswer({ has_multiple: false }), false);
  assert.equal(normalizeSectionModeAnswer('TRUE'), true);
  assert.throws(() => normalizeSectionModeAnswer(1), /has_multiple 必须是布尔值/);
  assert.throws(() => normalizeSectionModeAnswer({ has_multiple: 'yes' }), /has_multiple 必须是布尔值/);
  assert.throws(() => normalizeSectionModeAnswer(undefined), /has_multiple 必须是布尔值/);
  assert.equal(normalizeJevProbability(0), 0);
  assert.equal(normalizeJevProbability(1), 1);
  assert.equal(normalizeJevProbability(1.01), null);
  assert.equal(normalizeJevProbability(-0.1), null);
  assert.equal(normalizeJevProbability('0.5'), null);
});
