import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { eventBus } from '../events/bus';
import { createDualLayerPdfService, validateSourceFile, DUAL_LAYER_PDF_CHANNEL, type DualLayerPdfService } from './service';
import type { ConvertDeps } from './convert';
import type { PdfProbe } from './types';
import type { OcrPackageInfo } from './ocrPackage';

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

const SIMPLE_PROBE: PdfProbe = {
  pageCount: 1,
  pages: [{
    index: 0,
    width: 595,
    height: 842,
    texts: [{ text: '服务测试正文', matrix: [12, 0, 0, 12, 72, 700], advance: 100 }],
    imageRegions: [],
  }],
  outline: [{ title: '第一章', pageIndex: 0, top: 800, children: [] }],
  title: '源 PDF',
};

function makeDeps(overrides: {
  probe?: (bytes: Buffer, opts?: { signal?: AbortSignal }) => Promise<PdfProbe>;
  render?: () => Promise<string>;
} = {}): Partial<ConvertDeps> {
  const ocrInfo: OcrPackageInfo = { available: false, installed: false, version: '', dir: '', source: '', message: '未安装文字识别组件（ocr-v1）' };
  return {
    probePdf: overrides.probe || (async () => SIMPLE_PROBE),
    renderPdfPages: async (options) => {
      await fs.promises.mkdir(options.outputDir, { recursive: true });
      const files: string[] = [];
      for (let index = 0; index < SIMPLE_PROBE.pageCount; index += 1) {
        const file = path.join(options.outputDir, `page-${String(index + 1).padStart(5, '0')}.jpg`);
        await fs.promises.writeFile(file, TINY_JPEG);
        files.push(file);
      }
      if (overrides.render) await overrides.render();
      return files;
    },
    resolveOcrPackage: () => ocrInfo,
    createOcrRunner: async () => {
      throw new Error('本测试不应创建 OCR 运行器');
    },
  };
}

async function withTemp<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlp-service-test-'));
  try {
    return await run(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - start > timeoutMs) throw new Error('等待服务状态超时');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function makeService(root: string, deps: Partial<ConvertDeps>): DualLayerPdfService {
  let counter = 0;
  return createDualLayerPdfService({
    workspaceDir: () => root,
    deps,
    randomId: () => `id-${++counter}`,
  });
}

test('validateSourceFile：按扩展名校验文件头并清理文件名路径', () => {
  assert.deepEqual(validateSourceFile('../../规划/示例.PDF', Buffer.from('%PDF-1.5\n')), { ext: '.pdf', fileName: '示例.PDF' });
  assert.equal(validateSourceFile('a.docx', Buffer.from('PK\x03\x04rest')).ext, '.docx');
  assert.equal(validateSourceFile('a.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])).ext, '.doc');
  assert.throws(() => validateSourceFile('a.pdf', Buffer.from('not pdf')), /不是有效的 PDF/);
  assert.throws(() => validateSourceFile('a.docx', Buffer.from('not zip')), /不是有效的 DOCX/);
  assert.throws(() => validateSourceFile('a.doc', Buffer.from('not ole')), /不是有效的 Word/);
  assert.throws(() => validateSourceFile('a.txt', Buffer.from('x')), /不支持的文件类型/);
  assert.throws(() => validateSourceFile('a.pdf', Buffer.alloc(0)), /空文件/);
});

test('服务：上传、排队转换、SSE 状态、下载与删除文件', async () => {
  await withTemp(async (root) => {
    const projectId = 990001;
    const service = makeService(root, makeDeps());
    const events: unknown[] = [];
    const unsubscribe = eventBus.subscribe(String(projectId), (event) => {
      if (event.channel === DUAL_LAYER_PDF_CHANNEL) events.push(event.data);
    });
    try {
      const upload = await service.uploadFiles(projectId, [
        { fileName: '../../示例.pdf', buffer: Buffer.from('%PDF-1.5\nfake pdf') },
        { fileName: 'bad.txt', buffer: Buffer.from('x') },
      ]);
      assert.equal(upload.items.length, 1);
      assert.equal(upload.errors.length, 1);
      assert.match(upload.errors[0], /bad\.txt/);
      assert.equal(upload.items[0].fileName, '示例.pdf');
      assert.equal(upload.items[0].status, 'pending');
      // 源文件写入项目工作区 sources/，路径不含上传时的 ../。
      assert.match(upload.items[0].sourcePath, /^dual-layer-pdf\/sources\/id-1\.pdf$/);
      assert.ok(fs.existsSync(path.join(root, upload.items[0].sourcePath)));

      const started = await service.start(projectId);
      assert.equal(started.running, true);
      await waitFor(async () => !(await service.getState(projectId)).running);
      const state = await service.getState(projectId);
      assert.equal(state.items[0].status, 'done');
      assert.equal(state.items[0].pageCount, 1);
      assert.equal(state.task?.status, 'success');
      assert.ok(state.items[0].warnings.length === 0);
      assert.ok(events.length >= 2);
      const lastEvent = events[events.length - 1] as { state?: { items?: Array<{ status: string }> } };
      assert.equal(lastEvent.state?.items?.[0]?.status, 'done');

      const download = await service.resolveDownload(projectId, state.items[0].id);
      assert.equal(download.fileName, '示例.pdf');
      assert.ok(fs.existsSync(download.path));
      const probe = await import('./pdfInspect').then((module) => module.probePdf(fs.readFileSync(download.path)));
      assert.match(probe.pages[0].texts.map((item) => item.text).join(''), /服务测试正文/);

      const persisted = JSON.parse(await fs.promises.readFile(path.join(root, 'dual-layer-pdf', 'state.json'), 'utf-8'));
      assert.equal(persisted.items.length, 1);
      assert.equal(persisted.items[0].status, 'done');

      const afterRemove = await service.removeItem(projectId, state.items[0].id);
      assert.equal(afterRemove.items.length, 0);
      assert.equal(fs.existsSync(download.path), false);
      assert.equal(fs.existsSync(path.join(root, upload.items[0].sourcePath)), false);
    } finally {
      unsubscribe();
    }
  });
});

test('服务：取消会终止当前任务并标记 canceled，可再次开始', async () => {
  await withTemp(async (root) => {
    const projectId = 990002;
    let probeStarted = false;
    const deps = makeDeps({
      probe: async (_bytes, options) => new Promise<PdfProbe>((_, reject) => {
        probeStarted = true;
        options?.signal?.addEventListener('abort', () => {
          const error = new Error('已取消');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      }),
    });
    const service = makeService(root, deps);
    await service.uploadFiles(projectId, [{ fileName: '取消.pdf', buffer: Buffer.from('%PDF-1.5\n') }]);
    await service.start(projectId);
    await waitFor(async () => probeStarted);
    await service.cancel(projectId);
    await waitFor(async () => !(await service.getState(projectId)).running);
    const state = await service.getState(projectId);
    assert.equal(state.items[0].status, 'canceled');
    assert.equal(state.task?.status, 'canceled');
    assert.equal(state.items[0].outputPath, '');

    // 没有 pending 项时 start 只返回当前状态。
    const again = await service.start(projectId);
    assert.equal(again.running, false);
  });
});

test('服务：失败可重试，重试成功；活动任务未完成时不能移除或重复开始', async () => {
  await withTemp(async (root) => {
    const projectId = 990003;
    let attempts = 0;
    const deps = makeDeps({
      probe: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('模拟解析失败');
        return SIMPLE_PROBE;
      },
    });
    const service = makeService(root, deps);
    const upload = await service.uploadFiles(projectId, [{ fileName: '重试.pdf', buffer: Buffer.from('%PDF-1.5\n') }]);
    const itemId = upload.items[0].id;
    await service.start(projectId);
    await waitFor(async () => !(await service.getState(projectId)).running);
    let state = await service.getState(projectId);
    assert.equal(state.items[0].status, 'error');
    assert.match(state.items[0].message, /模拟解析失败/);
    assert.equal(state.task?.status, 'error');
    assert.match(state.task?.logs.join('\n') || '', /重试\.pdf：模拟解析失败/);
    const retried = await service.retryItem(projectId, itemId);
    assert.equal(retried.running, true);
    await assert.rejects(() => service.start(projectId), /当前已有转换任务正在运行/);
    await waitFor(async () => !(await service.getState(projectId)).running);
    state = await service.getState(projectId);
    assert.equal(state.items[0].status, 'done');
    assert.equal(attempts, 2);
    assert.equal(state.task?.status, 'success');
  });
});

test('服务：重启中断恢复为错误可重试，越界输出路径被拒绝', async () => {
  await withTemp(async (root) => {
    const projectId = 990004;
    const first = makeService(root, makeDeps());
    const upload = await first.uploadFiles(projectId, [{ fileName: '恢复.pdf', buffer: Buffer.from('%PDF-1.5\n') }]);
    const itemId = upload.items[0].id;
    const stateFile = path.join(root, 'dual-layer-pdf', 'state.json');
    const persisted = JSON.parse(await fs.promises.readFile(stateFile, 'utf-8'));
    persisted.items[0].status = 'rendering';
    persisted.task = { taskId: 'old', status: 'running', progress: 40, message: '渲染中', logs: [], startedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    await fs.promises.writeFile(stateFile, JSON.stringify(persisted));

    const second = makeService(root, makeDeps());
    const recovered = await second.getState(projectId);
    assert.equal(recovered.items[0].status, 'error');
    assert.match(recovered.items[0].message, /服务重启或任务中断/);
    assert.equal(recovered.task?.status, 'error');

    // 被篡改的 state.json 输出路径：解析下载时必须拒绝。
    persisted.items[0].status = 'done';
    persisted.items[0].outputPath = 'dual-layer-pdf/../../outside.pdf';
    await fs.promises.writeFile(stateFile, JSON.stringify(persisted));
    const third = makeService(root, makeDeps());
    await assert.rejects(() => third.resolveDownload(projectId, itemId), /越界/);
    await assert.rejects(() => third.removeItem(projectId, 'not-exist'), /文件不存在/);
  });
});

test('服务：逐页图片 ZIP 开关输出按页命名的 JPG 压缩包，删除文件时同步清理', async () => {
  await withTemp(async (root) => {
    const projectId = 990005;
    const service = makeService(root, makeDeps());
    const initial = await service.getState(projectId);
    assert.equal(initial.pdfEnabled, true);
    assert.equal(initial.imageZipEnabled, false);
    const enabled = await service.setOptions(projectId, { pdfEnabled: false, imageZipEnabled: true });
    assert.equal(enabled.pdfEnabled, false);
    assert.equal(enabled.imageZipEnabled, true);
    assert.equal(enabled.ocrEnabled, true);

    const uploaded = await service.uploadFiles(projectId, [{ fileName: '逐页图片.pdf', buffer: Buffer.from('%PDF-1.5\n') }]);
    assert.equal(uploaded.items[0].imageZipPath, '');
    await service.start(projectId);
    await waitFor(async () => !(await service.getState(projectId)).running);

    const state = await service.getState(projectId);
    assert.equal(state.items[0].status, 'done');
    assert.equal(state.items[0].outputPath, '');
    assert.equal(state.items[0].outputName, '');
    assert.equal(state.items[0].imageZipPath, 'dual-layer-pdf/outputs/id-1.images.zip');
    assert.equal(state.items[0].imageZipName, '逐页图片_图片.zip');
    assert.match(state.task?.logs.join('\n') || '', /已生成逐页图片 ZIP：逐页图片_图片\.zip（1 页）/);

    const download = await service.resolveImageZipDownload(projectId, state.items[0].id);
    assert.equal(download.fileName, '逐页图片_图片.zip');
    await assert.rejects(() => service.resolveDownload(projectId, state.items[0].id), /尚未转换完成/);
    const zip = new AdmZip(fs.readFileSync(download.path));
    const entries = zip.getEntries();
    assert.deepEqual(entries.map((entry) => entry.entryName), ['逐页图片_001.jpg']);
    assert.deepEqual(entries[0].getData(), TINY_JPEG);

    await service.removeItem(projectId, state.items[0].id);
    assert.equal(fs.existsSync(download.path), false);
  });
});

test('服务：不能关闭最后一个导出格式', async () => {
  await withTemp(async (root) => {
    const service = makeService(root, makeDeps());
    await assert.rejects(() => service.setOptions(990007, { pdfEnabled: false }), /请至少选择生成双层 PDF 或逐页图片 ZIP/);
    await service.setOptions(990007, { imageZipEnabled: true });
    await assert.rejects(() => service.setOptions(990007, { imageZipEnabled: false }), /请至少选择生成双层 PDF 或逐页图片 ZIP/);
  });
});

test('服务：逐页图片 ZIP 转换失败时清理半成品且不可下载', async () => {
  await withTemp(async (root) => {
    const projectId = 990006;
    const service = makeService(root, makeDeps({
      probe: async () => {
        throw new Error('模拟解析失败');
      },
    }));
    await service.setOptions(projectId, { imageZipEnabled: true });
    const uploaded = await service.uploadFiles(projectId, [{ fileName: '失败.pdf', buffer: Buffer.from('%PDF-1.5\n') }]);
    await service.start(projectId);
    await waitFor(async () => !(await service.getState(projectId)).running);
    const state = await service.getState(projectId);
    assert.equal(state.items[0].status, 'error');
    assert.equal(state.items[0].imageZipPath, '');
    assert.equal(fs.existsSync(path.join(root, 'dual-layer-pdf', 'outputs', 'id-1.images.zip')), false);
    await assert.rejects(
      () => service.resolveImageZipDownload(projectId, uploaded.items[0].id),
      /尚未转换完成/,
    );
  });
});
