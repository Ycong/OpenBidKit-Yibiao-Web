import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { buildDualLayerPdfRoutes } from './dual-layer-pdf';
import { createDualLayerPdfService } from '../dual-layer-pdf/service';
import type { ConvertDeps } from '../dual-layer-pdf/convert';
import type { PdfProbe } from '../dual-layer-pdf/types';
import type { OcrPackageInfo } from '../dual-layer-pdf/ocrPackage';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip') as new (file?: string | Buffer) => {
  addFile(name: string, data: Buffer): void;
  toBuffer(): Buffer;
  getEntries(): Array<{ entryName: string; getData(): Buffer }>;
};

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

const PROBE: PdfProbe = {
  pageCount: 1,
  pages: [{
    index: 0,
    width: 595,
    height: 842,
    texts: [{ text: '路由测试正文', matrix: [12, 0, 0, 12, 72, 700], advance: 100 }],
    imageRegions: [],
  }],
  outline: [{ title: '第一章', pageIndex: 0, top: 800, children: [] }],
};

function fakeDeps(): Partial<ConvertDeps> {
  const ocrInfo: OcrPackageInfo = { available: false, installed: false, version: '', dir: '', source: '', message: '未安装文字识别组件（ocr-v1）' };
  return {
    probePdf: async () => PROBE,
    renderPdfPages: async (options) => {
      await fs.promises.mkdir(options.outputDir, { recursive: true });
      const file = path.join(options.outputDir, 'page-00001.jpg');
      await fs.promises.writeFile(file, TINY_JPEG);
      return [file];
    },
    resolveOcrPackage: () => ocrInfo,
    createOcrRunner: async () => {
      throw new Error('本测试不应创建 OCR 运行器');
    },
  };
}

function multipartPayload(parts: Array<{ name?: string; filename?: string; data: Buffer | string; contentType?: string }>): { boundary: string; body: Buffer } {
  const boundary = '----dlp-test-boundary';
  const chunks: Buffer[] = [];
  for (const part of parts) {
    let header = `--${boundary}\r\n`;
    if (part.filename) {
      header += `Content-Disposition: form-data; name="${part.name || 'file'}"; filename="${part.filename}"\r\n`;
      header += `Content-Type: ${part.contentType || 'application/octet-stream'}\r\n\r\n`;
    } else {
      header += `Content-Disposition: form-data; name="${part.name || 'field'}"\r\n\r\n`;
    }
    chunks.push(Buffer.from(header, 'utf-8'));
    chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data, 'utf-8'));
    chunks.push(Buffer.from('\r\n', 'utf-8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf-8'));
  return { boundary, body: Buffer.concat(chunks) };
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - start > timeoutMs) throw new Error('等待路由服务状态超时');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function fakeOcrZip(): Buffer {
  const manifest = {
    format: 1,
    version: '1.0.0',
    runtime: { script: 'ort/ort.wasm.bundle.min.mjs', wasm: 'ort/ort-wasm-simd-threaded.wasm' },
    detection: { model: 'det.onnx', mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225], thresh: 0.3, boxThresh: 0.6, unclipRatio: 1.5, maxSideLength: 1600 },
    orientation: { model: 'cls.onnx', width: 192, height: 48, mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] },
    recognition: { model: 'rec.onnx', height: 48, dictionary: 'dict.txt' },
  };
  const zip = new AdmZip();
  for (const [name, data] of Object.entries({
    'manifest.json': JSON.stringify(manifest),
    'dict.txt': 'a\nb',
    'det.onnx': 'det',
    'rec.onnx': 'rec',
    'cls.onnx': 'cls',
    'ort/ort.wasm.bundle.min.mjs': 'export default {}',
    'ort/ort-wasm-simd-threaded.wasm': 'wasm',
  })) zip.addFile(name, Buffer.from(data));
  return zip.toBuffer();
}

test('双层 PDF 路由：状态、上传、转换、下载、失败码与 OCR 包权限', async (t) => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlp-route-test-'));
  const previousUploadDir = process.env.YIBIAO_OCR_UPLOAD_DIR;
  process.env.YIBIAO_OCR_UPLOAD_DIR = path.join(root, 'ocr-upload');
  t.after(async () => {
    if (previousUploadDir === undefined) delete process.env.YIBIAO_OCR_UPLOAD_DIR;
    else process.env.YIBIAO_OCR_UPLOAD_DIR = previousUploadDir;
    await fs.promises.rm(root, { recursive: true, force: true });
  });

  const projectId = 991001;
  const service = createDualLayerPdfService({ workspaceDir: (pid) => path.join(root, String(pid)), deps: fakeDeps() });
  const app = Fastify();
  t.after(() => app.close());
  await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });
  app.addHook('onRequest', async (req) => {
    const headers = req.headers as Record<string, string | undefined>;
    (req as unknown as { projectId: number }).projectId = Number(headers['x-test-project-id'] || projectId);
    (req as unknown as { user: { id: number; username: string; role: string } }).user = {
      id: 7,
      username: 'tester',
      role: headers['x-test-role'] || 'user',
    };
  });
  await app.register(buildDualLayerPdfRoutes(service), { prefix: '/api' });
  await app.ready();

  const state0 = await app.inject({ method: 'GET', url: '/api/dual-layer-pdf/state' });
  assert.equal(state0.statusCode, 200);
  assert.deepEqual(state0.json(), {
    running: false,
    canceling: false,
    ocrEnabled: true,
    pdfEnabled: true,
    imageZipEnabled: false,
    task: null,
    items: [],
  });

  const env = await app.inject({ method: 'GET', url: '/api/dual-layer-pdf/environment' });
  assert.equal(env.statusCode, 200);
  const envJson = env.json();
  assert.equal(typeof envJson.mutool.available, 'boolean');
  assert.equal(typeof envJson.chromium.available, 'boolean');
  assert.equal(typeof envJson.libreoffice.available, 'boolean');
  assert.equal(envJson.ocr.available, false);
  assert.equal(envJson.ocr.limits.packageBytes, 100 * 1024 * 1024);

  // 处理参数：OCR 开关校验与持久化
  const badOptions = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: { ocrEnabled: 'yes' } });
  assert.equal(badOptions.statusCode, 400);
  const emptyOptions = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: {} });
  assert.equal(emptyOptions.statusCode, 400);
  assert.match(emptyOptions.json().error, /至少提供 ocrEnabled、pdfEnabled 或 imageZipEnabled/);
  const badImageZip = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: { imageZipEnabled: 'yes' } });
  assert.equal(badImageZip.statusCode, 400);
  assert.match(badImageZip.json().error, /imageZipEnabled 必须是布尔值/);
  const options = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: { ocrEnabled: false } });
  assert.equal(options.statusCode, 200);
  assert.equal(options.json().ocrEnabled, false);
  const optionsOn = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: { ocrEnabled: true } });
  assert.equal(optionsOn.json().ocrEnabled, true);
  const imagesOn = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: { imageZipEnabled: true } });
  assert.equal(imagesOn.statusCode, 200);
  assert.equal(imagesOn.json().imageZipEnabled, true);
  assert.equal(imagesOn.json().ocrEnabled, true);
  const pdfOff = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: { pdfEnabled: false } });
  assert.equal(pdfOff.statusCode, 200);
  assert.equal(pdfOff.json().pdfEnabled, false);
  const badPdf = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: { pdfEnabled: 'yes' } });
  assert.equal(badPdf.statusCode, 400);
  assert.match(badPdf.json().error, /pdfEnabled 必须是布尔值/);
  await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/options', payload: { pdfEnabled: true } });

  // 无文件上传 → 422
  const emptyForm = multipartPayload([{ name: 'note', data: 'x' }]);
  const noFile = await app.inject({
    method: 'POST',
    url: '/api/dual-layer-pdf/files',
    headers: { 'content-type': `multipart/form-data; boundary=${emptyForm.boundary}` },
    payload: emptyForm.body,
  });
  assert.equal(noFile.statusCode, 422);

  // 合法 PDF + 非法 txt 一起上传：保留合法项并回报错误
  const form = multipartPayload([
    { name: 'files', filename: '测试文件.pdf', contentType: 'application/pdf', data: '%PDF-1.5\nfake pdf' },
    { name: 'files', filename: 'bad.txt', contentType: 'text/plain', data: 'nope' },
  ]);
  const uploaded = await app.inject({
    method: 'POST',
    url: '/api/dual-layer-pdf/files',
    headers: { 'content-type': `multipart/form-data; boundary=${form.boundary}` },
    payload: form.body,
  });
  assert.equal(uploaded.statusCode, 200, uploaded.body);
  const uploadedJson = uploaded.json();
  assert.equal(uploadedJson.items.length, 1);
  assert.equal(uploadedJson.items[0].fileName, '测试文件.pdf');
  assert.equal(uploadedJson.errors.length, 1);
  assert.match(uploadedJson.errors[0], /bad\.txt/);
  const itemId = uploadedJson.items[0].id as string;

  // 只传非法文件 → 422 且带明确原因
  const onlyBad = multipartPayload([{ name: 'files', filename: 'x.pdf', data: 'not-a-pdf' }]);
  const rejected = await app.inject({
    method: 'POST',
    url: '/api/dual-layer-pdf/files',
    headers: { 'content-type': `multipart/form-data; boundary=${onlyBad.boundary}` },
    payload: onlyBad.body,
  });
  assert.equal(rejected.statusCode, 422);
  assert.match(rejected.json().error, /不是有效的 PDF/);

  const started = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/start' });
  assert.equal(started.statusCode, 200);
  assert.equal(started.json().running, true);
  await waitFor(async () => !(await service.getState(projectId)).running);

  const state = (await app.inject({ method: 'GET', url: '/api/dual-layer-pdf/state' })).json();
  assert.equal(state.items[0].status, 'done');
  assert.equal(state.task.status, 'success');

  const download = await app.inject({ method: 'GET', url: `/api/dual-layer-pdf/download/${itemId}` });
  assert.equal(download.statusCode, 200);
  assert.equal(download.headers['content-type'], 'application/pdf');
  assert.match(String(download.headers['content-disposition']), /^attachment;.*filename\*=UTF-8''/);
  assert.equal(download.rawPayload.subarray(0, 5).toString('latin1'), '%PDF-');

  const imageDownload = await app.inject({ method: 'GET', url: `/api/dual-layer-pdf/download/${itemId}/images` });
  assert.equal(imageDownload.statusCode, 200);
  assert.equal(imageDownload.headers['content-type'], 'application/zip');
  assert.match(String(imageDownload.headers['content-disposition']), /^attachment;.*filename\*=UTF-8''/);
  const zip = new AdmZip(imageDownload.rawPayload);
  const entries = zip.getEntries();
  assert.deepEqual(entries.map((entry) => entry.entryName), ['测试文件_001.jpg']);
  assert.deepEqual(entries[0].getData(), TINY_JPEG);
  const imageMissing = await app.inject({ method: 'GET', url: '/api/dual-layer-pdf/download/not-exist/images' });
  assert.equal(imageMissing.statusCode, 404);

  const missing = await app.inject({ method: 'GET', url: '/api/dual-layer-pdf/download/not-exist' });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error, '文件不存在');

  const retryUnknown = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/retry', payload: { itemId: 'not-exist' } });
  assert.equal(retryUnknown.statusCode, 400);
  const retryDone = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/retry', payload: { itemId } });
  assert.equal(retryDone.statusCode, 400);
  assert.match(retryDone.json().error, /只有失败或已取消/);
  const removeNoId = await app.inject({ method: 'POST', url: '/api/dual-layer-pdf/remove', payload: {} });
  assert.equal(removeNoId.statusCode, 400);

  // 项目隔离：另一个项目看不到当前项目文件
  const otherState = await app.inject({ method: 'GET', url: '/api/dual-layer-pdf/state', headers: { 'x-test-project-id': '991002' } });
  assert.equal(otherState.statusCode, 200);
  assert.equal(otherState.json().items.length, 0);
  const otherDownload = await app.inject({ method: 'GET', url: `/api/dual-layer-pdf/download/${itemId}`, headers: { 'x-test-project-id': '991002' } });
  assert.equal(otherDownload.statusCode, 404);

  // OCR 依赖包上传：普通用户 403；管理员传非法 zip 400；合法 ocr-v1 zip 安装成功
  const ocrForm = multipartPayload([{ name: 'file', filename: 'ocr-v1.zip', contentType: 'application/zip', data: fakeOcrZip() }]);
  const forbidden = await app.inject({
    method: 'POST',
    url: '/api/dual-layer-pdf/ocr-package',
    headers: { 'content-type': `multipart/form-data; boundary=${ocrForm.boundary}`, 'x-test-role': 'user' },
    payload: ocrForm.body,
  });
  assert.equal(forbidden.statusCode, 403);

  const badZip = multipartPayload([{ name: 'file', filename: 'bad.zip', data: 'plain text not zip' }]);
  const badInstall = await app.inject({
    method: 'POST',
    url: '/api/dual-layer-pdf/ocr-package',
    headers: { 'content-type': `multipart/form-data; boundary=${badZip.boundary}`, 'x-test-role': 'admin' },
    payload: badZip.body,
  });
  assert.equal(badInstall.statusCode, 400);
  assert.match(badInstall.json().error, /zip/);

  const installed = await app.inject({
    method: 'POST',
    url: '/api/dual-layer-pdf/ocr-package',
    headers: { 'content-type': `multipart/form-data; boundary=${ocrForm.boundary}`, 'x-test-role': 'admin' },
    payload: ocrForm.body,
  });
  assert.equal(installed.statusCode, 200, installed.body);
  assert.equal(installed.json().ocr.available, true);
  assert.equal(installed.json().ocr.source, 'upload');
  assert.equal(installed.json().ocr.version, '1.0.0');
  assert.ok(fs.existsSync(path.join(root, 'ocr-upload', 'manifest.json')));
});
