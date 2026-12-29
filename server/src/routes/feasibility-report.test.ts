import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import Fastify from 'fastify';

process.env.JWT_SECRET = 'test-only-secret-that-is-at-least-32-characters';

function readZipEntry(buffer: Buffer, entryName: string): string {
  let offset = 0;
  while (offset + 30 < buffer.length) {
    const signature = buffer.readUInt32LE(offset);
    if (signature !== 0x04034b50) break;
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.slice(nameStart, nameStart + fileNameLength).toString('utf8');
    const dataStart = nameStart + fileNameLength + extraLength;
    const data = buffer.slice(dataStart, dataStart + compressedSize);
    if (name === entryName) {
      if (method === 0) return data.toString('utf8');
      if (method === 8) return inflateRawSync(data).toString('utf8');
      throw new Error(`Unsupported zip compression method: ${method}`);
    }
    offset = dataStart + compressedSize;
  }
  return '';
}

async function withTempDataDir<T>(run: () => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'feasibility-routes-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dir;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const { feasibilityReportRoutes } = await import('./feasibility-report');
const { exportRoutes } = await import('./export');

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
  app.register(feasibilityReportRoutes, { prefix: '/api' });
  app.register(exportRoutes, { prefix: '/api' });
  return app;
}

test('可研路由：项目资料、分析、目录、正文与步骤的状态读写闭环', async () => {
  await withTempDataDir(async () => {
    const app = buildApp();
    try {
      let response = await app.inject({ method: 'GET', url: '/api/feasibility-report/state' });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().step, 'materials');

      response = await app.inject({
        method: 'POST',
        url: '/api/feasibility-report/project-info',
        payload: { projectInfo: { projectName: '路由测试项目' } },
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().projectInfo.projectName, '路由测试项目');

      response = await app.inject({
        method: 'POST',
        url: '/api/feasibility-report/analysis',
        payload: { markdown: '## 项目概况\n\n路由分析' },
      });
      assert.equal(response.statusCode, 200);
      assert.match(response.json().analysisMarkdown, /路由分析/);

      response = await app.inject({
        method: 'POST',
        url: '/api/feasibility-report/outline-config',
        payload: { outlineTemplate: 'industrial', targetWords: 2000, referenceDocumentIds: ['doc1'] },
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().outlineTemplate, 'industrial');
      assert.equal(response.json().targetWords, 2000);

      response = await app.inject({
        method: 'POST',
        url: '/api/feasibility-report/outline',
        payload: {
          outlineData: {
            outline: [{
              id: '1',
              title: '概述',
              description: '总述',
              children: [{ id: '1.1', title: '项目概况', description: '概况' }],
            }],
            project_name: '路由测试项目',
          },
          reason: 'replace',
        },
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().outlineData.outline[0].children[0].id, '1.1');

      response = await app.inject({
        method: 'POST',
        url: '/api/feasibility-report/chapter-content',
        payload: { nodeId: '1.1', content: '路由正文内容' },
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().outlineData.outline[0].children[0].content, '路由正文内容');

      response = await app.inject({ method: 'POST', url: '/api/feasibility-report/step', payload: { step: 'content' } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().step, 'content');
    } finally {
      await app.close();
    }
  });
});

test('可研路由：校验失败返回 400 中文错误；重置恢复默认状态', async () => {
  await withTempDataDir(async () => {
    const app = buildApp();
    try {
      let response = await app.inject({
        method: 'POST',
        url: '/api/feasibility-report/project-info',
        payload: { projectInfo: { projectName: '   ' } },
      });
      assert.equal(response.statusCode, 400);
      assert.match(response.json().error, /请填写项目名称/);

      await app.inject({
        method: 'POST',
        url: '/api/feasibility-report/project-info',
        payload: { projectInfo: { projectName: '待重置项目' } },
      });
      await app.inject({
        method: 'POST',
        url: '/api/feasibility-report/analysis',
        payload: { markdown: '分析内容' },
      });
      response = await app.inject({ method: 'POST', url: '/api/feasibility-report/clear', payload: {} });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().success, true);
      assert.equal(response.json().state.step, 'materials');
      assert.equal(response.json().state.projectInfo.projectName, '');
      assert.equal(response.json().state.analysisMarkdown, '');
      assert.equal(response.json().state.outlineData, null);
    } finally {
      await app.close();
    }
  });
});

test('可研路由：导出请求透传 feasibility_options，生成可研封面/编制说明/附表', async () => {
  await withTempDataDir(async () => {
    const app = buildApp();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/export/word',
        payload: {
          project_name: '路由导出项目',
          outline: [{ id: '1', title: '概述', content: '路由导出正文。' }],
          feasibility_options: {
            includeCover: true,
            includePreparationNotes: true,
            includeAppendixTables: true,
            documentCode: 'KYBG-ROUTE',
            project_info: {
              projectName: '路由导出项目',
              constructionUnit: '路由建设单位',
              totalInvestment: '5000 万元',
            },
          },
        },
      });
      assert.equal(response.statusCode, 200);
      assert.match(String(response.headers['content-type']), /wordprocessingml\.document/);
      const xml = readZipEntry(response.rawPayload, 'word/document.xml');
      assert.match(xml, /可行性研究报告编制说明/);
      assert.match(xml, /KYBG-ROUTE/);
      assert.match(xml, /可研报告附表汇总/);
      assert.match(xml, /路由导出正文/);
    } finally {
      await app.close();
    }
  });
});
