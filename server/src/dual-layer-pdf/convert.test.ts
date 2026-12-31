import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { convertToDualLayerPdf, readJpegSize, type ConvertDeps } from './convert';
import { probePdf } from './pdfInspect';
import { isAbortError } from './render';
import type { PdfPageContent, PdfProbe } from './types';
import type { OcrRunner } from './ocrRuntime';
import type { OcrPackageInfo } from './ocrPackage';

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

function fakePage(index: number, overrides: Partial<PdfPageContent> = {}): PdfPageContent {
  return {
    index,
    width: 595,
    height: 842,
    texts: index === 0
      ? [{ text: '正文文字', matrix: [12, 0, 0, 12, 72, 700], advance: 100 }]
      : [],
    imageRegions: [],
    ...overrides,
  };
}

function fakeProbe(overrides: Partial<PdfProbe> = {}): PdfProbe {
  return {
    pageCount: 2,
    pages: [
      fakePage(0, { imageRegions: [{ x: 50, y: 100, width: 300, height: 200 }] }),
      fakePage(1, { texts: [{ text: '第二页正文', matrix: [12, 0, 0, 12, 72, 700], advance: 100 }] }),
    ],
    outline: [{ title: '第一章 总则', pageIndex: 0, top: 800, children: [] }],
    title: '源文档',
    ...overrides,
  };
}

interface FakeState {
  runnerErrors: string[];
  recognizeCalls: Array<{ regions: number; nativeTexts: number; scale: number; imagePrefix: string }>;
  runnerClosed: number;
  createRunnerCalls: number;
  renderCalls: Array<{ dpi?: number; pages: number }>;
}

function makeDeps(options: {
  probe?: (bytes: Buffer, opts?: { signal?: AbortSignal }) => Promise<PdfProbe>;
  ocr?: { available: boolean; message?: string };
  runnerError?: string;
  pageError?: string;
  onRender?: (options: { signal?: AbortSignal; dpi?: number }) => Promise<void>;
} = {}): { deps: Partial<ConvertDeps>; state: FakeState } {
  const state: FakeState = { runnerErrors: [], recognizeCalls: [], runnerClosed: 0, createRunnerCalls: 0, renderCalls: [] };
  const probe = fakeProbe();
  const ocrInfo: OcrPackageInfo = options.ocr?.available === false
    ? { available: false, installed: false, version: '', dir: '', source: '', message: options.ocr.message || '未安装文字识别组件（ocr-v1）' }
    : { available: true, installed: true, version: '1.0.0', dir: '/fake/ocr', source: 'env', message: '' };
  const runner: OcrRunner = {
    async recognizePage(input) {
      if (options.pageError) throw new Error(options.pageError);
      state.recognizeCalls.push({
        regions: input.regions.length,
        nativeTexts: input.nativeTexts.length,
        scale: input.scale,
        imagePrefix: input.image.subarray(0, 2).toString('hex'),
      });
      return [{ text: 'OCR识别文字', matrix: [10, 0, 0, 10, 60, 500], advance: 90 }];
    },
    async close() {
      state.runnerClosed += 1;
    },
  };
  const deps: Partial<ConvertDeps> = {
    probePdf: async (bytes, opts) => {
      if (options.probe) return options.probe(bytes, opts);
      return probe;
    },
    renderPdfPages: async (renderOptions) => {
      state.renderCalls.push({ dpi: renderOptions.dpi, pages: probe.pageCount });
      await options.onRender?.({ signal: renderOptions.signal, dpi: renderOptions.dpi });
      await fs.promises.mkdir(renderOptions.outputDir, { recursive: true });
      const files: string[] = [];
      for (let index = 0; index < probe.pageCount; index += 1) {
        const file = path.join(renderOptions.outputDir, `page-${String(index + 1).padStart(5, '0')}.jpg`);
        await fs.promises.writeFile(file, TINY_JPEG);
        files.push(file);
      }
      return files;
    },
    convertOfficeToPdf: async (sourcePath, workDir) => {
      const pdfPath = path.join(workDir, 'converted.pdf');
      await fs.promises.mkdir(workDir, { recursive: true });
      await fs.promises.writeFile(pdfPath, '%PDF-1.5\n');
      return { pdfPath, label: 'LibreOffice' };
    },
    createOcrRunner: async () => {
      state.createRunnerCalls += 1;
      if (options.runnerError) throw new Error(options.runnerError);
      return runner;
    },
    resolveOcrPackage: () => ocrInfo,
  };
  return { deps, state };
}

async function withWorkDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlp-convert-test-'));
  try {
    return await run(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

test('convertToDualLayerPdf：正文 + 图片页 OCR 文字都进入输出 PDF，保留书签与标题', async () => {
  await withWorkDir(async (dir) => {
    const source = path.join(dir, 'source.pdf');
    const output = path.join(dir, 'out', 'dual.pdf');
    await fs.promises.writeFile(source, '%PDF-1.5\n');
    const { deps, state } = makeDeps();
    const result = await convertToDualLayerPdf({
      sourcePath: source,
      outputPath: output,
      workDir: path.join(dir, 'work'),
      title: '测试文档',
      deps,
    });
    assert.deepEqual(result, {
      pageCount: 2,
      outlineCount: 1,
      backendLabel: '',
      ocrImagePages: 1,
      ocrFailedPages: 0,
      ocrUsed: true,
      warnings: [],
    });
    assert.equal(state.createRunnerCalls, 1);
    assert.equal(state.runnerClosed, 1);
    assert.deepEqual(state.recognizeCalls, [{ regions: 1, nativeTexts: 1, scale: 200 / 72, imagePrefix: 'ffd8' }]);
    assert.deepEqual(state.renderCalls.map((call) => call.dpi), [150, 200]);

    const bytes = await fs.promises.readFile(output);
    const probe = await probePdf(bytes);
    assert.equal(probe.pageCount, 2);
    assert.equal(probe.title, '测试文档');
    assert.equal(probe.outline[0].title, '第一章 总则');
    const firstPage = probe.pages[0].texts.map((item) => item.text).join('');
    assert.match(firstPage, /正文文字/);
    assert.match(firstPage, /OCR识别文字/);
    assert.match(probe.pages[1].texts.map((item) => item.text).join(''), /第二页正文/);
    assert.equal(probe.pages[0].imageRegions.length, 1);
    assert.deepEqual(readJpegSize(TINY_JPEG), { width: 1, height: 1 });
  });
});

test('convertToDualLayerPdf：可仅生成逐页图片 ZIP，不创建双层 PDF 或 OCR 运行器', async () => {
  await withWorkDir(async (dir) => {
    const source = path.join(dir, 'source.pdf');
    const output = path.join(dir, 'dual.pdf');
    const imageZip = path.join(dir, 'pages.zip');
    await fs.promises.writeFile(source, '%PDF-1.5\n');
    const { deps, state } = makeDeps();
    const result = await convertToDualLayerPdf({
      sourcePath: source,
      outputPath: output,
      workDir: path.join(dir, 'work'),
      title: '逐页图片',
      outputPdfEnabled: false,
      pageImagesZipPath: imageZip,
      deps,
    });

    assert.equal(fs.existsSync(output), false);
    assert.equal(fs.existsSync(imageZip), true);
    assert.equal(state.createRunnerCalls, 0);
    assert.equal(result.ocrUsed, false);
    const archive = new AdmZip(imageZip);
    assert.deepEqual(archive.getEntries().map((entry) => entry.entryName), ['逐页图片_001.jpg', '逐页图片_002.jpg']);
  });
});

test('convertToDualLayerPdf：没有选择任何输出格式时拒绝转换', async () => {
  await withWorkDir(async (dir) => {
    const source = path.join(dir, 'source.pdf');
    await fs.promises.writeFile(source, '%PDF-1.5\n');
    const { deps } = makeDeps();
    await assert.rejects(() => convertToDualLayerPdf({
      sourcePath: source,
      outputPath: path.join(dir, 'dual.pdf'),
      workDir: path.join(dir, 'work'),
      title: '无输出',
      outputPdfEnabled: false,
      deps,
    }), /请至少选择生成双层 PDF 或逐页图片 ZIP/);
  });
});

test('convertToDualLayerPdf：未安装 OCR 依赖时降级，保留正文文字层与告警', async () => {
  await withWorkDir(async (dir) => {
    const source = path.join(dir, 'source.pdf');
    const output = path.join(dir, 'dual.pdf');
    await fs.promises.writeFile(source, '%PDF-1.5\n');
    const { deps, state } = makeDeps({ ocr: { available: false, message: '未安装文字识别组件（ocr-v1）' } });
    const result = await convertToDualLayerPdf({
      sourcePath: source,
      outputPath: output,
      workDir: path.join(dir, 'work'),
      title: '降级测试',
      deps,
    });
    assert.equal(result.ocrUsed, false);
    assert.equal(result.ocrImagePages, 0);
    assert.equal(state.createRunnerCalls, 0);
    assert.match(result.warnings.join('\n'), /文字识别不可用：未安装文字识别组件（ocr-v1）/);
    assert.match(result.warnings.join('\n'), /保留正文文字层/);
    const probe = await probePdf(await fs.promises.readFile(output));
    const firstPage = probe.pages[0].texts.map((item) => item.text).join('');
    assert.match(firstPage, /正文文字/);
    assert.doesNotMatch(firstPage, /OCR识别文字/);
  });
});

test('convertToDualLayerPdf：关闭 OCR 参数时不创建运行器，只保留正文文字层', async () => {
  await withWorkDir(async (dir) => {
    const source = path.join(dir, 'source.pdf');
    const output = path.join(dir, 'dual.pdf');
    await fs.promises.writeFile(source, '%PDF-1.5\n');
    const { deps, state } = makeDeps();
    const result = await convertToDualLayerPdf({
      sourcePath: source,
      outputPath: output,
      workDir: path.join(dir, 'work'),
      title: '关闭 OCR',
      ocrEnabled: false,
      deps,
    });
    assert.equal(result.ocrUsed, false);
    assert.equal(result.ocrImagePages, 0);
    assert.equal(state.createRunnerCalls, 0);
    assert.equal(state.recognizeCalls.length, 0);
    assert.match(result.warnings.join('\n'), /已关闭离线 OCR/);
    const probe = await probePdf(await fs.promises.readFile(output));
    const firstPage = probe.pages[0].texts.map((item) => item.text).join('');
    assert.match(firstPage, /正文文字/);
    assert.doesNotMatch(firstPage, /OCR识别文字/);
  });
});

test('convertToDualLayerPdf：OCR 引擎启动失败或单页失败都降级并保留正文层', async () => {
  await withWorkDir(async (dir) => {
    const source = path.join(dir, 'source.pdf');
    await fs.promises.writeFile(source, '%PDF-1.5\n');
    // 引擎启动失败
    {
      const output = path.join(dir, 'runner-fail.pdf');
      const { deps, state } = makeDeps({ runnerError: 'Chromium 启动失败' });
      const result = await convertToDualLayerPdf({
        sourcePath: source,
        outputPath: output,
        workDir: path.join(dir, 'work-1'),
        title: 't',
        deps,
      });
      assert.equal(result.ocrUsed, false);
      assert.equal(state.createRunnerCalls, 1);
      assert.match(result.warnings.join('\n'), /文字识别不可用：Chromium 启动失败/);
      const probe = await probePdf(await fs.promises.readFile(output));
      assert.match(probe.pages[0].texts.map((item) => item.text).join(''), /正文文字/);
    }
    // 单页识别失败
    {
      const output = path.join(dir, 'page-fail.pdf');
      const { deps, state } = makeDeps({ pageError: '模型推理异常' });
      const result = await convertToDualLayerPdf({
        sourcePath: source,
        outputPath: output,
        workDir: path.join(dir, 'work-2'),
        title: 't',
        deps,
      });
      assert.equal(result.ocrUsed, false);
      assert.equal(result.ocrImagePages, 1);
      assert.equal(result.ocrFailedPages, 1);
      assert.equal(state.runnerClosed, 1);
      assert.match(result.warnings.join('\n'), /有 1 页的图片文字识别失败/);
      const probe = await probePdf(await fs.promises.readFile(output));
      assert.match(probe.pages[0].texts.map((item) => item.text).join(''), /正文文字/);
    }
  });
});

test('convertToDualLayerPdf：取消与缺少 LibreOffice 都失败且不留半成品', async () => {
  await withWorkDir(async (dir) => {
    const source = path.join(dir, 'source.pdf');
    await fs.promises.writeFile(source, '%PDF-1.5\n');
    // 调用前已取消
    {
      const output = path.join(dir, 'aborted.pdf');
      const controller = new AbortController();
      controller.abort();
      const { deps } = makeDeps();
      await assert.rejects(
        () => convertToDualLayerPdf({ sourcePath: source, outputPath: output, workDir: path.join(dir, 'work-a'), title: 't', signal: controller.signal, deps }),
        (error: unknown) => isAbortError(error),
      );
      assert.equal(fs.existsSync(output), false);
    }
    // 渲染途中取消
    {
      const output = path.join(dir, 'aborted-mid.pdf');
      const controller = new AbortController();
      const { deps } = makeDeps({
        onRender: async ({ signal }) => {
          controller.abort();
          await new Promise((resolve) => setTimeout(resolve, 10));
          if (signal?.aborted) {
            const error = new Error('已取消');
            error.name = 'AbortError';
            throw error;
          }
        },
      });
      await assert.rejects(
        () => convertToDualLayerPdf({ sourcePath: source, outputPath: output, workDir: path.join(dir, 'work-b'), title: 't', signal: controller.signal, deps }),
        (error: unknown) => isAbortError(error),
      );
      assert.equal(fs.existsSync(output), false);
    }
    // Word 输入但缺少 LibreOffice
    {
      const docx = path.join(dir, 'word.docx');
      await fs.promises.writeFile(docx, Buffer.from('PK\x03\x04fake'));
      const output = path.join(dir, 'word.pdf');
      const { deps } = makeDeps();
      deps.convertOfficeToPdf = async () => {
        const error = new Error('未找到 LibreOffice，无法把 Word 转为 PDF。') as Error & { code?: string };
        error.code = 'LIBREOFFICE_MISSING';
        throw error;
      };
      await assert.rejects(
        () => convertToDualLayerPdf({ sourcePath: docx, outputPath: output, workDir: path.join(dir, 'work-c'), title: 't', deps }),
        /未找到 LibreOffice/,
      );
      assert.equal(fs.existsSync(output), false);
    }
  });
});

test('convertToDualLayerPdf：渲染页数不一致与页数超限明确报错', async () => {
  await withWorkDir(async (dir) => {
    const source = path.join(dir, 'source.pdf');
    await fs.promises.writeFile(source, '%PDF-1.5\n');
    const { deps } = makeDeps({ probe: async () => fakeProbe() });
    deps.renderPdfPages = async () => [path.join(dir, 'only-one.jpg')];
    await assert.rejects(
      () => convertToDualLayerPdf({ sourcePath: source, outputPath: path.join(dir, 'a.pdf'), workDir: path.join(dir, 'work-a'), title: 't', deps }),
      /渲染页数不一致/,
    );
    const manyPages = fakeProbe({
      pageCount: 501,
      pages: Array.from({ length: 501 }, (_, index) => fakePage(index)),
    });
    const { deps: deps2 } = makeDeps({ probe: async () => manyPages });
    await assert.rejects(
      () => convertToDualLayerPdf({ sourcePath: source, outputPath: path.join(dir, 'b.pdf'), workDir: path.join(dir, 'work-b'), title: 't', deps: deps2 }),
      /页数过多（501 页）/,
    );
  });
});
