import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-illustrations-route-'));
process.env.YIBIAO_DATA_DIR = dataDir;
process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

const { illustrationRoutes } = await import('./illustrations');

function buildApp() {
  const app = Fastify();
  app.addHook('onRequest', async (req) => {
    (req as unknown as { projectId: number }).projectId = 1;
  });
  app.register(illustrationRoutes, { prefix: '/api' });
  return app;
}

function seedAsset(bucket: string, fileName: string, content: Buffer): void {
  const dir = path.join(dataDir, '1', 'workspace', bucket);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, fileName), content);
}

test('GET /api/illustrations/:bucket/:file 返回项目 workspace 下的配图', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  seedAsset('generated-images', 'demo.png', png);
  const app = buildApp();
  const response = await app.inject({ method: 'GET', url: '/api/illustrations/generated-images/demo.png' });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'image/png');
  assert.deepEqual(response.rawPayload, png);
  await app.close();
});

test('GET /api/illustrations 不存在返回 404，非法目录返回 400', async () => {
  const app = buildApp();

  const missing = await app.inject({ method: 'GET', url: '/api/illustrations/generated-images/missing.png' });
  assert.equal(missing.statusCode, 404);

  const badBucket = await app.inject({ method: 'GET', url: '/api/illustrations/other/demo.png' });
  assert.equal(badBucket.statusCode, 400);

  await app.close();
});

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});
