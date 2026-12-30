// P1-2 设置页运维接口：存储用量/清理、系统字体、Jev 测试、模型信息探测。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from 'node:http';
import Fastify from 'fastify';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

const { adminRoutes } = await import('./admin');
const { systemRoutes } = await import('./system');
const { aiRoutes } = await import('./ai');
const { configRoutes } = await import('./config');

async function withDataDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'admin-ops-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dir;
  try {
    await run(dir);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('存储用量：分类统计用户/共享/Agent 缓存/诊断日志并可清理缓存', async () => {
  await withDataDir(async (dir) => {
    const write = async (relative: string, content: string) => {
      const target = path.join(dir, relative);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, 'utf-8');
    };
    await write('1/workspace/keep.txt', '12345');
    await write('shared/knowledge-base/keep.txt', '123');
    await write('agent-runtime/task/a.txt', '1234567');
    await write('agent-cache/cache.bin', '1234');
    await write('ai-diagnostics/run.log', '12');
    const app = Fastify();
    app.register(adminRoutes, { prefix: '/api' });
    try {
      let response = await app.inject({ method: 'GET', url: '/api/admin/storage/usage' });
      assert.equal(response.statusCode, 200);
      let usage = response.json();
      assert.equal(usage.exists, true);
      assert.equal(usage.totalBytes, 5 + 3 + 7 + 4 + 2);
      const byKey = Object.fromEntries(usage.categories.map((item: any) => [item.key, item]));
      assert.equal(byKey.users.bytes, 5);
      assert.equal(byKey.shared.bytes, 3);
      assert.equal(byKey['agent-runtime'].bytes, 7);
      assert.equal(byKey['agent-cache'].bytes, 4);
      assert.equal(byKey['agent-cache'].cleanable, true);
      assert.equal(byKey['ai-diagnostics'].bytes, 2);
      assert.equal(byKey.users.cleanable, false);
      assert.equal(usage.cleanableBytes, 6);

      // 只清理 agent-cache
      response = await app.inject({ method: 'POST', url: '/api/admin/storage/clean', payload: { categories: ['agent-cache'] } });
      assert.equal(response.statusCode, 200);
      let result = response.json();
      assert.equal(result.success, true);
      assert.deepEqual(result.cleaned, ['agent-cache']);
      assert.equal(result.freedBytes, 4);
      await assert.rejects(fs.access(path.join(dir, 'agent-cache', 'cache.bin')));
      await fs.access(path.join(dir, 'agent-cache'));
      await fs.access(path.join(dir, 'ai-diagnostics', 'run.log'));
      await fs.access(path.join(dir, '1', 'workspace', 'keep.txt'));

      // 默认清理剩余可清理项（ai-diagnostics）
      response = await app.inject({ method: 'POST', url: '/api/admin/storage/clean', payload: {} });
      assert.equal(response.statusCode, 200);
      result = response.json();
      assert.deepEqual(result.cleaned, ['agent-cache', 'ai-diagnostics']);
      assert.equal(result.freedBytes, 2);
      await assert.rejects(fs.access(path.join(dir, 'ai-diagnostics', 'run.log')));
      await fs.access(path.join(dir, 'shared', 'knowledge-base', 'keep.txt'));

      // 非可清理项拒绝且不删除用户数据
      response = await app.inject({ method: 'POST', url: '/api/admin/storage/clean', payload: { categories: ['users'] } });
      assert.equal(response.statusCode, 400);
      assert.match(response.json().message, /只能清理/);
      await fs.access(path.join(dir, '1', 'workspace', 'keep.txt'));

      response = await app.inject({ method: 'POST', url: '/api/admin/storage/clean', payload: { categories: 'users' } });
      assert.equal(response.statusCode, 400);
    } finally {
      await app.close();
    }
  });
});

test('GET /system/fonts：返回注入的字体列表；失败返回 503', async () => {
  const app = Fastify();
  app.register(systemRoutes, {
    prefix: '/api',
    listSystemFonts: async () => ({ families: ['Noto Sans CJK SC'], fonts: [{ family: 'Noto Sans CJK SC', style: 'Regular' }] }),
  });
  try {
    const response = await app.inject({ method: 'GET', url: '/api/system/fonts' });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().families, ['Noto Sans CJK SC']);
  } finally {
    await app.close();
  }

  const failing = Fastify();
  failing.register(systemRoutes, {
    prefix: '/api',
    listSystemFonts: async () => {
      throw new Error('fc-list not found');
    },
  });
  try {
    const response = await failing.inject({ method: 'GET', url: '/api/system/fonts' });
    assert.equal(response.statusCode, 503);
    assert.match(response.json().error, /fc-list not found/);
  } finally {
    await failing.close();
  }
});

test('POST /ai/test-jev：表单覆盖配置测试连通性；缺少/非法参数返回 400；上游失败返回 502', async () => {
  const seen: Array<{ auth: string; body: any }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ auth: String(req.headers.authorization || ''), body: JSON.parse(body || '{}') });
      res.setHeader('content-type', 'application/json');
      if (req.url?.includes('fail')) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: 'upstream failed' }));
        return;
      }
      res.end(JSON.stringify({ answers: { result: { noul: 0.73 } } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/v1/systemone`;

  const app = Fastify();
  app.decorate('prisma', {
    appConfig: { upsert: async () => ({ data: {} }) },
    userConfig: { upsert: async () => ({ data: {} }) },
  });
  app.addHook('onRequest', async (req) => {
    (req as unknown as { user: { id: number; username: string; role: string } }).user = { id: 1, username: 'tester', role: 'admin' };
  });
  app.register(aiRoutes, { prefix: '/api' });
  try {
    let response = await app.inject({ method: 'POST', url: '/api/ai/test-jev', payload: { baseUrl, modelName: 'jev-latest', apiKey: 'secret' } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().success, true);
    assert.equal(response.json().probability, 0.73);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].auth, 'Bearer secret');
    assert.equal(seen[0].body.model, 'jev-latest');
    assert.equal(seen[0].body.questions.result.type, 'noul');
    assert.equal(typeof seen[0].body.state, 'string');

    response = await app.inject({ method: 'POST', url: '/api/ai/test-jev', payload: { baseUrl: 'ftp://x', modelName: 'm', apiKey: 'k' } });
    assert.equal(response.statusCode, 400);
    assert.match(response.json().message, /Base URL/);

    response = await app.inject({ method: 'POST', url: '/api/ai/test-jev', payload: { baseUrl, modelName: '', apiKey: 'k' } });
    assert.equal(response.statusCode, 400);
    assert.match(response.json().message, /模型名称/);

    response = await app.inject({ method: 'POST', url: '/api/ai/test-jev', payload: { baseUrl, modelName: 'm', apiKey: '' } });
    assert.equal(response.statusCode, 400);
    assert.match(response.json().message, /API Key/);

    const failUrl = `http://127.0.0.1:${port}/fail`;
    response = await app.inject({ method: 'POST', url: '/api/ai/test-jev', payload: { baseUrl: failUrl, modelName: 'm', apiKey: 'k' } });
    assert.equal(response.statusCode, 502);
    assert.equal(response.json().success, false);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('GET /config/model-info：代理模型信息探测，上游异常返回 502', async () => {
  const originalFetch = globalThis.fetch;
  let requested = '';
  globalThis.fetch = (async (input: any) => {
    requested = String(input);
    if (requested.includes('boom')) {
      return { ok: false, status: 500, json: async () => ({ message: '上游错误' }) } as never;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ code: 0, syncedAt: '2026-01-01', model: { reasoningEfforts: ['low'], context: 1000, output: 500, temperatureStatus: 'supported' } }),
    } as never;
  }) as never;
  const app = Fastify();
  app.decorate('prisma', {});
  app.register(configRoutes, { prefix: '/api' });
  try {
    let response = await app.inject({ method: 'GET', url: '/api/config/model-info?modelName=demo-model' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().success, true);
    assert.match(requested, /modelName=demo-model/);
    assert.deepEqual(response.json().model.reasoningEfforts, ['low']);

    response = await app.inject({ method: 'GET', url: '/api/config/model-info?modelName=boom' });
    assert.equal(response.statusCode, 502);
    assert.equal(response.json().success, false);
    assert.match(response.json().message, /上游错误/);

    response = await app.inject({ method: 'GET', url: '/api/config/model-info' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().success, false);
    assert.match(response.json().message, /请先填写文本模型名称/);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});
