import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

function buildApp() {
  const app = Fastify();
  app.decorate('prisma', {
    project: {
      findUnique: async () => null,
      update: async () => null,
    },
  });
  app.addHook('onRequest', async (req) => {
    (req as unknown as { projectId: number }).projectId = 1;
  });
  app.register(exportRoutesPlugin, { prefix: '/api' });
  return app;
}

const { exportRoutes: exportRoutesPlugin } = await import('./export');

test('POST /api/export/preview 返回 docx 字节且不触发下载', async () => {
  const app = buildApp();
  const response = await app.inject({
    method: 'POST',
    url: '/api/export/preview',
    payload: {
      outline: [{ id: '1', title: '测试小节', description: '', content: '这是正文内容。' }],
      export_format: null,
    },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], DOCX_MIME);
  assert.equal(response.headers['content-disposition'], undefined);
  assert.equal(response.rawPayload.subarray(0, 2).toString('latin1'), 'PK');
  await app.close();
});

test('POST /api/export/preview 空大纲返回 400', async () => {
  const app = buildApp();
  const response = await app.inject({
    method: 'POST',
    url: '/api/export/preview',
    payload: { outline: [], export_format: null },
  });

  assert.equal(response.statusCode, 400);
  assert.match(response.json().error, /没有可预览的正文/);
  await app.close();
});

test('POST /api/export/word 仍以附件形式返回 docx', async () => {
  const app = buildApp();
  const response = await app.inject({
    method: 'POST',
    url: '/api/export/word',
    payload: {
      outline: [{ id: '1', title: '测试小节', description: '', content: '这是正文内容。' }],
      export_format: null,
    },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], DOCX_MIME);
  assert.match(String(response.headers['content-disposition']), /^attachment;/);
  assert.equal(response.rawPayload.subarray(0, 2).toString('latin1'), 'PK');
  await app.close();
});
