// P0-5 预览接口测试：模板样张预览（OpenXmlHelper + docxBuilder 降级）与商务章节 Word 预览。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

const { templateRoutes } = await import('./templates');
const { exportRoutes } = await import('./export');
const { setOpenXmlHelperServiceForTest } = await import('../openxml/service');

async function withDataDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'preview-routes-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dir;
  try {
    await run(dir);
  } finally {
    setOpenXmlHelperServiceForTest(null);
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function buildTemplateApp() {
  const app = Fastify();
  app.decorate('prisma', {});
  app.addHook('onRequest', async (req) => {
    (req as unknown as { user: { id: number; username: string; role: string } }).user = { id: 1, username: 'tester', role: 'admin' };
  });
  app.register(templateRoutes, { prefix: '/api' });
  return app;
}

function buildExportApp() {
  const app = Fastify();
  app.decorate('prisma', {});
  app.addHook('onRequest', async (req) => {
    (req as unknown as { projectId: number }).projectId = 1;
  });
  app.register(exportRoutes, { prefix: '/api' });
  return app;
}

function templatePreviewFake(captured: Array<Record<string, unknown>>) {
  return {
    isAvailable: () => true,
    createRestrictedHtmlDocx: async (workspaceDir: string, html: string, exportFormat: Record<string, unknown>) => {
      captured.push({ workspaceDir, html, exportFormat });
      return {
        bytes: Buffer.from('FAKE-DOCX'),
        roles: ['heading1'],
        imageWarnings: [],
        businessFieldIds: [],
        businessWarnings: [],
        pendingMarkCount: 0,
        toc: null,
        tocOnlyBytes: null,
        pageRefs: null,
      };
    },
  };
}

test('POST /templates/render-preview：OpenXmlHelper 可用时返回真实样张字节与预览头', async () => {
  await withDataDir(async (dir) => {
    const captured: Array<Record<string, unknown>> = [];
    setOpenXmlHelperServiceForTest(templatePreviewFake(captured) as never);
    const app = buildTemplateApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/templates/render-preview',
        payload: { html: '<p>样张内容</p>', export_format: { page: { margin_top_cm: 2 } } },
      });
      assert.equal(response.statusCode, 200);
      assert.match(String(response.headers['content-type']), /wordprocessingml/);
      assert.equal(response.headers['x-preview-engine'], 'openxml');
      assert.ok(String(response.headers['x-preview-key'] || '').length === 64);
      assert.equal(response.body, 'FAKE-DOCX');
      assert.equal(captured.length, 1);
      assert.equal(captured[0].html, '<p>样张内容</p>');
      assert.deepEqual(captured[0].exportFormat, { page: { margin_top_cm: 2 } });
      assert.equal(captured[0].workspaceDir, path.join(dir, '1', 'workspace'));
    } finally {
      await app.close();
    }
  });
});

test('POST /templates/render-preview：OpenXmlHelper 不可用时降级 docxBuilder，失败时记录原因', async () => {
  await withDataDir(async () => {
    let helperState: 'unavailable' | 'throws' = 'unavailable';
    setOpenXmlHelperServiceForTest({
      isAvailable: () => helperState === 'throws',
      createRestrictedHtmlDocx: async () => {
        throw new Error('helper 启动失败');
      },
    } as never);
    const app = buildTemplateApp();
    try {
      let response = await app.inject({
        method: 'POST',
        url: '/api/templates/render-preview',
        payload: { html: '<p>回退内容</p>', exportFormat: {} },
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['x-preview-engine'], 'docx-builder');
      assert.equal(response.headers['x-preview-fallback'], 'openxml-unavailable');
      // 返回的是有效 zip/docx（PK 头）
      assert.equal(response.rawPayload[0], 0x50);
      assert.equal(response.rawPayload[1], 0x4b);

      helperState = 'throws';
      response = await app.inject({
        method: 'POST',
        url: '/api/templates/render-preview',
        payload: { html: '<p>回退内容 2</p>' },
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['x-preview-engine'], 'docx-builder');
      assert.equal(response.headers['x-preview-fallback'], 'openxml-failed');

      response = await app.inject({ method: 'POST', url: '/api/templates/render-preview', payload: {} });
      assert.equal(response.statusCode, 400);
      assert.match(response.json().error, /HTML/);
    } finally {
      await app.close();
    }
  });
});

async function seedBidTemplate(dir: string, options: { filled: boolean } = { filled: true }) {
  const bidDir = path.join(dir, '1', 'workspace', 'technical-plan', 'bid-template');
  await fs.mkdir(bidDir, { recursive: true });
  const chapters = [
    { id: 'c1', title: '商务章节一', auto_fill: true, start_block: 1, end_block: 5 },
    { id: 'c2', title: '规则和页码', auto_fill: false, rule_page: true, start_block: 6, end_block: 9 },
  ];
  const meta = {
    version: 1,
    extractedAt: '2026-01-01T00:00:00.000Z',
    sourceDocxPaths: [],
    chapters,
    warnings: [],
    fieldCount: 0,
    candidateCount: 0,
    classificationSource: 'none',
    aiGroupCount: 0,
    positionCount: 0,
    removalCount: 0,
    repeatCount: 0,
    tableExpansionCount: 0,
  };
  await fs.writeFile(path.join(bidDir, 'meta.json'), JSON.stringify(meta), 'utf8');
  await fs.writeFile(path.join(bidDir, 'fields.json'), JSON.stringify({ version: 1, chapters, fields: [] }), 'utf8');
  await fs.writeFile(path.join(bidDir, 'rule-tables.json'), JSON.stringify({ ruleTables: [] }), 'utf8');
  await fs.writeFile(path.join(bidDir, 'template-source.docx'), 'SOURCE-DOCX');
  if (options.filled) await fs.writeFile(path.join(bidDir, 'template-filled.docx'), 'FILLED-DOCX');
}

test('POST /export/preview-business-chapter：已回填用 template-filled.docx 切章，规则表章节无规则表返回 404', async () => {
  await withDataDir(async (dir) => {
    await seedBidTemplate(dir, { filled: true });
    const captured: Array<Record<string, unknown>> = [];
    setOpenXmlHelperServiceForTest({
      isAvailable: () => true,
      createTemplateChapterDocx: async (workspaceDir: string, args: Record<string, unknown>) => {
        captured.push({ workspaceDir, args });
        return Buffer.from('CHAPTER-DOCX');
      },
    } as never);
    const app = buildExportApp();
    try {
      let response = await app.inject({ method: 'POST', url: '/api/export/preview-business-chapter', payload: { nodeId: 'c1' } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.body, 'CHAPTER-DOCX');
      assert.match(String(response.headers['content-type']), /wordprocessingml/);
      assert.equal(response.headers['x-preview-engine'], 'openxml');
      assert.equal(captured.length, 1);
      assert.deepEqual(captured[0].args, {
        input: 'technical-plan/bid-template/template-filled.docx',
        startBlock: 1,
        endBlock: 5,
      });
      assert.equal(captured[0].workspaceDir, path.join(dir, '1', 'workspace'));

      // 规则表章节在规则表为空时不可预览
      response = await app.inject({ method: 'POST', url: '/api/export/preview-business-chapter', payload: { nodeId: 'c2' } });
      assert.equal(response.statusCode, 404);
      assert.match(response.json().error, /规则表/);

      response = await app.inject({ method: 'POST', url: '/api/export/preview-business-chapter', payload: { nodeId: 'not-exist' } });
      assert.equal(response.statusCode, 404);
      response = await app.inject({ method: 'POST', url: '/api/export/preview-business-chapter', payload: {} });
      assert.equal(response.statusCode, 400);
    } finally {
      await app.close();
    }
  });
});

test('POST /export/preview-business-chapter：未回填用 template-source.docx；helper 不可用返回 503', async () => {
  await withDataDir(async (dir) => {
    await seedBidTemplate(dir, { filled: false });
    const captured: Array<Record<string, unknown>> = [];
    let available = true;
    setOpenXmlHelperServiceForTest({
      isAvailable: () => available,
      createTemplateChapterDocx: async (_workspaceDir: string, args: Record<string, unknown>) => {
        captured.push(args);
        return Buffer.from('SOURCE-CHAPTER');
      },
    } as never);
    const app = buildExportApp();
    try {
      let response = await app.inject({ method: 'POST', url: '/api/export/preview-business-chapter', payload: { nodeId: 'c1' } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.body, 'SOURCE-CHAPTER');
      assert.equal((captured[0] as { input: string }).input, 'technical-plan/bid-template/template-source.docx');

      available = false;
      response = await app.inject({ method: 'POST', url: '/api/export/preview-business-chapter', payload: { nodeId: 'c1' } });
      assert.equal(response.statusCode, 503);
      assert.match(response.json().error, /OpenXmlHelper/);
    } finally {
      await app.close();
    }
  });
});
