import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import * as XLSX from 'xlsx';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-check-export-route-'));
process.env.YIBIAO_DATA_DIR = dataDir;

const { duplicateCheckRoutes } = await import('../routes/duplicate-check');
const { rejectionCheckRoutes } = await import('../routes/rejection-check');
const { duplicateSheetNames, rejectionSheetNames } = await import('./service');

type Handler = (...args: any[]) => any;

function model(overrides: Record<string, Handler> = {}) {
  return {
    findMany: async () => [],
    findUnique: async () => null,
    findFirst: async () => null,
    create: async (args: any) => args?.data ?? null,
    update: async (args: any) => args?.data ?? null,
    upsert: async () => null,
    ...overrides,
  };
}

function fakePrisma(models: Record<string, unknown>) {
  return new Proxy(models, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return target[prop];
      return model();
    },
  });
}

function buildApp(routes: (app: FastifyInstance, opts: any) => Promise<void>, prisma: unknown) {
  const app = Fastify();
  (app as unknown as { prisma: unknown }).prisma = prisma;
  app.addHook('onRequest', async (req) => {
    (req as unknown as { projectId: number }).projectId = 1;
  });
  app.register(routes, { prefix: '/api' });
  return app;
}

function sheetRows(workbook: XLSX.WorkBook, name: string): unknown[][] {
  return XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: '' }) as unknown[][];
}

function decodeFileName(disposition: string): string {
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  return match ? decodeURIComponent(match[1]) : '';
}

const duplicateFileRow = {
  fileId: 'bid-1',
  role: 'bid',
  fileName: '投标A.docx',
  filePath: 'duplicate-check/sources/bid1.docx',
  extension: '.docx',
  size: 10,
  modifiedAt: '2026-12-29T00:00:00.000Z',
  sortOrder: 0,
};

function duplicatePrisma(options: { withData?: boolean } = {}) {
  const meta = {
    projectId: 1,
    step: 'analysis',
    activeAnalysisTab: 'metadata',
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
  };
  const section = {
    section: 'metadata',
    status: 'success',
    progress: 100,
    message: '',
    signature: 'sig-route',
    startedAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T09:00:00.000Z',
    statsJson: { files: [{ file_id: 'bid-1', file_name: '投标A.docx', status: 'success' }] },
  };
  return fakePrisma({
    duplicateCheckMeta: model({ findUnique: async () => meta }),
    duplicateCheckFile: model({ findMany: async () => (options.withData ? [duplicateFileRow] : []) }),
    duplicateCheckAnalysisSection: model({ findMany: async () => (options.withData ? [section] : []) }),
    duplicateCheckTask: model(),
    duplicateCheckContentFile: model(),
    duplicateCheckMetadataItem: model(),
  });
}

const bidDocumentRow = {
  documentId: 'bid-1',
  role: 'bid',
  fileName: '甲公司.docx',
  source: 'upload',
  markdownPath: 'rejection-check/bids/bid-1.md',
  parserLabel: null,
  importedAt: '2026-12-29T08:00:00.000Z',
};

function rejectionPrisma(options: { withData?: boolean } = {}) {
  const meta = {
    projectId: 1,
    step: 'results',
    activeDocumentTab: 'tender',
    activeResultTab: 'analysis',
    activeCheckResultTab: 'rejection',
    customCheckItems: '',
    checkOptionsJson: { rejectionCheck: true, typoCheck: true, logicCheck: true },
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
  };
  const resultRow = {
    status: 'success',
    inputSignature: 'sig-rej',
    activeFindingId: null,
    progressMessage: '',
    error: null,
    updatedAt: '2026-12-29T09:00:00.000Z',
  };
  return fakePrisma({
    rejectionCheckMeta: model({ findUnique: async () => meta }),
    rejectionCheckDocument: model({
      findMany: async (args: any) => (
        options.withData && args?.where?.role === 'bid' ? [bidDocumentRow] : []
      ),
      findFirst: async () => null,
    }),
    rejectionCheckTask: model(),
    rejectionCheckExtraction: model(),
    rejectionCheckResult: model({
      findUnique: async (args: any) => (
        options.withData && args?.where?.projectId_resultType?.resultType === 'rejection' ? resultRow : null
      ),
    }),
    rejectionCheckRiskFinding: model({
      findMany: async () => (options.withData
        ? [{
          findingId: 'f1',
          bidDocumentId: 'bid-1',
          type: 'invalidBid',
          severity: 'high',
          title: '缺少投标保证金',
          summary: '未提供缴纳凭证',
          requirement: '须提交保证金',
          bidEvidence: '投标文件未提及',
          riskReason: '可能被否决',
          suggestion: '补充凭证',
          sortOrder: 0,
        }]
        : []),
    }),
    rejectionCheckTypoFinding: model(),
    rejectionCheckLogicFinding: model(),
  });
}

test('GET /api/duplicate-check/export-excel 返回当前签名对应的 xlsx 附件', async () => {
  const app = buildApp(duplicateCheckRoutes, duplicatePrisma({ withData: true }));
  const response = await app.inject({ method: 'GET', url: '/api/duplicate-check/export-excel?signature=sig-route' });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(String(response.headers['content-disposition']), /^attachment; filename\*=UTF-8''/);
  assert.match(decodeFileName(String(response.headers['content-disposition'])), /^标书查重结果_\d{8}_\d{6}\.xlsx$/);
  assert.equal(Number(response.headers['content-length']), response.rawPayload.length);

  const workbook = XLSX.read(response.rawPayload, { type: 'buffer' });
  assert.deepEqual(workbook.SheetNames, [...duplicateSheetNames]);
  const overview = sheetRows(workbook, '查重概览');
  assert.deepEqual(overview[3].slice(0, 3), ['元数据', '已完成', 0]);
  assert.equal(overview[3][5], '投标A.docx');
  assert.deepEqual(sheetRows(workbook, '元数据')[0].slice(0, 1), ['元数据项']);
  assert.equal(sheetRows(workbook, '元数据')[0][3], '投标文件1：投标A.docx');
  await app.close();
});

test('GET /api/duplicate-check/export-excel 无数据或签名不匹配返回 422 JSON', async () => {
  const emptyApp = buildApp(duplicateCheckRoutes, duplicatePrisma());
  const empty = await emptyApp.inject({ method: 'GET', url: '/api/duplicate-check/export-excel?signature=sig-route' });
  assert.equal(empty.statusCode, 422);
  assert.deepEqual(empty.json(), { success: false, message: '没有可导出的当前标书查重结果' });
  await emptyApp.close();

  const staleApp = buildApp(duplicateCheckRoutes, duplicatePrisma({ withData: true }));
  const stale = await staleApp.inject({ method: 'GET', url: '/api/duplicate-check/export-excel?signature=old-sig' });
  assert.equal(stale.statusCode, 422);
  assert.deepEqual(stale.json(), { success: false, message: '没有可导出的当前标书查重结果' });
  await staleApp.close();
});

test('GET /api/rejection-check/export-excel 返回废标检查 xlsx 附件', async () => {
  const app = buildApp(rejectionCheckRoutes, rejectionPrisma({ withData: true }));
  const response = await app.inject({
    method: 'GET',
    url: '/api/rejection-check/export-excel?rejectionInputSignature=sig-rej&bidSignature=sig-bid',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(decodeFileName(String(response.headers['content-disposition'])), /^废标检查结果_\d{8}_\d{6}\.xlsx$/);

  const workbook = XLSX.read(response.rawPayload, { type: 'buffer' });
  assert.deepEqual(workbook.SheetNames, [...rejectionSheetNames]);
  const overview = sheetRows(workbook, '检查概览');
  assert.deepEqual(overview[3].slice(0, 3), ['废标项检查', '已完成', 1]);
  assert.equal(overview[3][4], '甲公司.docx');
  const rejection = sheetRows(workbook, '废标项');
  assert.deepEqual(rejection[0].slice(0, 5), ['序号', '投标文件序号', '投标文件名', '类型', '风险等级']);
  assert.deepEqual(rejection[1].slice(0, 10), [1, 1, '甲公司.docx', '无效标', '高风险', '缺少投标保证金', '未提供缴纳凭证', '须提交保证金', '投标文件未提及', '可能被否决']);
  await app.close();
});

test('GET /api/rejection-check/export-excel 签名失效或空数据返回 422 JSON', async () => {
  const staleApp = buildApp(rejectionCheckRoutes, rejectionPrisma({ withData: true }));
  const stale = await staleApp.inject({
    method: 'GET',
    url: '/api/rejection-check/export-excel?rejectionInputSignature=old&bidSignature=old',
  });
  assert.equal(stale.statusCode, 422);
  assert.deepEqual(stale.json(), { success: false, message: '没有可导出的当前废标检查结果' });
  await staleApp.close();

  const emptyApp = buildApp(rejectionCheckRoutes, rejectionPrisma());
  const empty = await emptyApp.inject({
    method: 'GET',
    url: '/api/rejection-check/export-excel?rejectionInputSignature=sig-rej&bidSignature=sig-bid',
  });
  assert.equal(empty.statusCode, 422);
  assert.deepEqual(empty.json(), { success: false, message: '没有可导出的当前废标检查结果' });
  await emptyApp.close();
});

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});
