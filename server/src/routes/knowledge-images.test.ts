import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { knowledgeImageRoutes } from './knowledge-images';

test('knowledge images routes: 注册、搜索与参数校验', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });
  app.decorate('prisma', {
    knowledgeFolder: { findMany: async () => [] },
  } as never);
  await app.register(knowledgeImageRoutes, { prefix: '/api' });
  await app.ready();

  const search = await app.inject({ method: 'GET', url: '/api/knowledge-images/search?q=测试' });
  assert.equal(search.statusCode, 200);
  assert.deepEqual(search.json(), { images: [], total: 0 });

  const noFolder = await app.inject({ method: 'GET', url: '/api/knowledge-images' });
  assert.equal(noFolder.statusCode, 400);
  assert.equal(noFolder.json().message, '请选择图片文件夹');

  const boundary = '----kb-test-boundary';
  const body = [
    `--${boundary}`,
    'Content-Disposition: form-data; name="folderId"',
    '',
    'folder-1',
    `--${boundary}--`,
    '',
  ].join('\r\n');
  const noFile = await app.inject({
    method: 'POST',
    url: '/api/knowledge-images',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: body,
  });
  assert.equal(noFile.statusCode, 400);
  assert.equal(noFile.json().message, '请选择要上传的图片');
});
