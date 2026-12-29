import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import test from 'node:test';
import { requestJevNoulWithConfig } from './service';

async function withServer(
  handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => handler(req, body, res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    await run(`http://127.0.0.1:${port}/v1/systemone`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const question = {
  instructions: '本次招标项目是否实际划分为两个或以上独立的投标范围？',
  criteria: { true: '至少两个独立范围', false: '只有一个' },
};

test('Jev Noul 请求：POST 原文与问题，解析 answers.result.noul 概率', async () => {
  let seenUrl = '';
  let seenAuth = '';
  let seenLongContext = '';
  let seenBody: Record<string, unknown> = {};
  await withServer((req, body, res) => {
    seenUrl = req.url || '';
    seenAuth = String(req.headers.authorization || '');
    seenLongContext = String(req.headers['typesafe-danger-zone-long-context'] || '');
    seenBody = JSON.parse(body);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ model: 'jev-latest', answers: { result: { noul: 0.73 } }, usage: { input_tokens: 12, output_tokens: 0 } }));
  }, async (url) => {
    const probability = await requestJevNoulWithConfig({}, {
      baseUrl: url,
      modelName: 'jev-latest',
      apiKey: 'secret-key',
      state: '招标原文',
      question,
    });
    assert.equal(probability, 0.73);
  });
  assert.equal(seenUrl, '/v1/systemone');
  assert.equal(seenAuth, 'Bearer secret-key');
  assert.equal(seenLongContext, 'true');
  assert.equal(seenBody.model, 'jev-latest');
  assert.equal(seenBody.state, '招标原文');
  const questions = seenBody.questions as { result: Record<string, unknown> };
  assert.equal(questions.result.type, 'noul');
  assert.equal(questions.result.instructions, question.instructions);
  assert.deepEqual(questions.result.criteria, question.criteria);
});

test('Jev Noul 响应缺少有效概率时报错', async () => {
  await withServer((_req, _body, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ answers: { result: {} } }));
  }, async (url) => {
    await assert.rejects(
      () => requestJevNoulWithConfig({}, { baseUrl: url, modelName: 'jev-latest', apiKey: 'k', state: 'x', question }),
      /Jev 未返回有效的判断结果/,
    );
  });
});

test('Jev Noul 非 2xx 响应报 HTTP 状态错误', async () => {
  await withServer((_req, _body, res) => {
    res.statusCode = 503;
    res.end('service unavailable');
  }, async (url) => {
    await assert.rejects(
      () => requestJevNoulWithConfig({}, { baseUrl: url, modelName: 'jev-latest', apiKey: 'k', state: 'x', question }),
      /Jev 请求失败（HTTP 503）/,
    );
  });
});

test('Jev Noul 缺少配置时在发请求前报错', async () => {
  await assert.rejects(
    () => requestJevNoulWithConfig({}, { state: 'x', question }),
    /请先填写 Jev Base URL/,
  );
  await assert.rejects(
    () => requestJevNoulWithConfig({}, { baseUrl: 'https://example.com', state: 'x', question }),
    /请先填写 Jev 模型名称/,
  );
  await assert.rejects(
    () => requestJevNoulWithConfig({}, { baseUrl: 'https://example.com', modelName: 'jev-latest', state: 'x', question }),
    /请先填写 Jev API Key/,
  );
});
