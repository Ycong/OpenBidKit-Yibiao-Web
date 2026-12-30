import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

const { agentRoutes } = await import('./agent');

function buildApp(options: { role?: string; agentService?: Record<string, unknown> } = {}) {
  const app = Fastify();
  app.decorate('agentService', options.agentService);
  app.decorate('prisma', { project: { findUnique: async () => null } });
  app.addHook('onRequest', async (req) => {
    (req as unknown as { user: { id: number; username: string; role: string } }).user = {
      id: 1,
      username: options.role === 'admin' ? 'admin' : 'user',
      role: options.role ?? 'admin',
    };
  });
  app.register(agentRoutes, { prefix: '/api' });
  return app;
}

test('POST /api/agent/run 非管理员返回 403', async () => {
  const app = buildApp({ role: 'user', agentService: { runTask: async () => ({ success: true }) } });
  const response = await app.inject({ method: 'POST', url: '/api/agent/run', payload: { task: '测试' } });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().success, false);
  await app.close();
});

test('POST /api/agent/run 缺少 task/prompt 返回 400', async () => {
  const app = buildApp({ agentService: { runTask: async () => ({ success: true }) } });
  const response = await app.inject({ method: 'POST', url: '/api/agent/run', payload: { title: '无任务' } });
  assert.equal(response.statusCode, 400);
  assert.match(response.json().message, /task|prompt/);
  await app.close();
});

test('POST /api/agent/run 未初始化 agentService 返回 503', async () => {
  const app = buildApp({ agentService: undefined });
  const response = await app.inject({ method: 'POST', url: '/api/agent/run', payload: { task: '测试' } });
  assert.equal(response.statusCode, 503);
  await app.close();
});

test('POST /api/agent/run 透传白名单字段并过滤非法 files', async () => {
  let received: Record<string, unknown> | null = null;
  const app = buildApp({
    agentService: {
      runTask: async (payload: Record<string, unknown>) => {
        received = payload;
        return {
          success: true,
          task_id: 'task-1',
          title: '测试任务',
          workspace_dir: '/tmp/ws',
          output_file: 'agent-result.md',
          output_content: '# 结果',
          assistant_text: '# 结果',
          diff: [],
          session_id: 'sess-1',
          retry_count: 0,
          retry_attempts: [],
        };
      },
    },
  });
  const response = await app.inject({
    method: 'POST',
    url: '/api/agent/run',
    payload: {
      title: '测试任务',
      task: '输出结果',
      output_file: 'agent-result.md',
      timeout_ms: 60000,
      max_retries: 1,
      files: [
        { path: 'a.md', content: 'hello' },
        { path: 123, content: 'bad' },
        { path: 'b.md' },
        null,
      ],
      signal: 'should-be-ignored',
      validateOutput: 'not-a-function',
    },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().success, true);
  assert.equal(response.json().task_id, 'task-1');
  assert.ok(received);
  const payload = received as Record<string, unknown>;
  assert.equal(payload.task, '输出结果');
  assert.equal(payload.timeout_ms, 60000);
  assert.deepEqual(payload.files, [{ path: 'a.md', content: 'hello' }]);
  assert.equal(payload.signal, undefined);
  assert.equal(payload.validateOutput, undefined);
  await app.close();
});
