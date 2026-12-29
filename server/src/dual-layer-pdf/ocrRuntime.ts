// 服务端离线 OCR 运行器：用 playwright-core 启动 Chromium，在本地页面中加载 ocr-v1 依赖包
// （onnxruntime-web + PP-OCRv5 模型）并执行推理。所有资源走 127.0.0.1 临时静态服务，不访问外网、
// 不依赖 Electron API。模型目录由 ocrPackage.ts 解析（上传目录优先，其次 YIBIAO_OCR_DIR）。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import { resolveChromiumExecutable } from '../illustration/render';
import { resolveInside, resolveOcrPackage } from './ocrPackage';
import type { Rect } from './geometry';
import type { DualLayerPdfText } from './types';

const BUNDLE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ocrPage.bundle.js');
const STARTUP_TIMEOUT_MS = 30000;
const ENGINE_INIT_TIMEOUT_MS = 120000;
const PAGE_OCR_TIMEOUT_MS = 180000;

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
window.__dualOcrErrors = [];
window.addEventListener('error', function (event) { window.__dualOcrErrors.push(event.message || '资源加载失败'); });
window.addEventListener('unhandledrejection', function (event) {
  window.__dualOcrErrors.push(String((event.reason && event.reason.message) || event.reason || '未知错误'));
});
</script>
<script type="module" src="/vendor/ocr.bundle.js"></script>
</body></html>`;

function mimeForFile(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.txt':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

function abortError(): Error {
  const error = new Error('OCR 已取消');
  error.name = 'AbortError';
  return error;
}

export interface RecognizePageInput {
  /** 整页 200 dpi 渲染图（JPEG/PNG）。 */
  image: Buffer;
  /** 页面高度（磅）。 */
  pageHeight: number;
  /** 图片区域（磅，左上原点）。 */
  regions: Rect[];
  /** 页面已有的正文文字（输出页坐标），用来跳过重叠位置。 */
  nativeTexts: DualLayerPdfText[];
  /** 渲染分辨率（像素/磅）。 */
  scale: number;
  signal?: AbortSignal;
  /** 单页识别超时，默认 180 秒。 */
  timeoutMs?: number;
}

export interface OcrRunner {
  recognizePage(input: RecognizePageInput): Promise<DualLayerPdfText[]>;
  close(): Promise<void>;
}

export interface OcrRunnerOptions {
  executablePath?: string;
  /** 显式指定 OCR 依赖包目录（缺省按 resolveOcrPackage 解析）。 */
  packageDir?: string;
}

/** 启动一个可复用的 Chromium OCR 页面；调用方用完后必须 close()。 */
export async function createOcrRunner(options: OcrRunnerOptions = {}): Promise<OcrRunner> {
  const info = options.packageDir
    ? { available: true, installed: true, dir: options.packageDir, message: '' }
    : resolveOcrPackage();
  if (!info.available || !info.dir) {
    throw new Error(info.message || '未安装文字识别组件');
  }
  const packageDir = info.dir;
  if (!fs.existsSync(BUNDLE_FILE)) {
    throw new Error('缺少离线 OCR 浏览器 bundle：请在 server 目录执行 npm run build:ocr-page');
  }
  const executablePath = options.executablePath || resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error('未找到可用的 Chromium/Chrome，无法运行离线 OCR：请设置 YIBIAO_CHROMIUM_EXECUTABLE 或在服务端安装 Chromium。');
  }

  const pageImages = new Map<string, Buffer>();
  let nextImageId = 0;
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(PAGE_HTML);
        return;
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname === '/vendor/ocr.bundle.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        fs.createReadStream(BUNDLE_FILE).pipe(res);
        return;
      }
      if (url.pathname.startsWith('/pkg/')) {
        const relative = decodeURIComponent(url.pathname.slice('/pkg/'.length));
        let target = '';
        try {
          target = resolveInside(packageDir, relative);
        } catch {
          res.writeHead(400);
          res.end();
          return;
        }
        if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': mimeForFile(target),
          'Content-Length': String(fs.statSync(target).size),
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(target).pipe(res);
        return;
      }
      if (url.pathname.startsWith('/page/')) {
        const bytes = pageImages.get(url.pathname.slice('/page/'.length));
        if (!bytes) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store' });
        res.end(bytes);
        return;
      }
      res.writeHead(404);
      res.end();
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  let browser: Browser | null = null;
  let page: Page | null = null;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    pageImages.clear();
    try {
      await browser?.close();
    } catch {
      /* 浏览器已退出时忽略 */
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  const readErrors = async (): Promise<string[]> => {
    if (!page || page.isClosed()) return [];
    try {
      return await page.evaluate(() => {
        const w = globalThis as unknown as { __dualOcrErrors?: string[] };
        return Array.isArray(w.__dualOcrErrors) ? w.__dualOcrErrors : [];
      });
    } catch {
      return [];
    }
  };

  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const w = globalThis as unknown as { __dualOcrReady?: boolean; __dualOcrErrors?: string[] };
      return w.__dualOcrReady === true || (Array.isArray(w.__dualOcrErrors) && w.__dualOcrErrors.length > 0);
    }, undefined, { timeout: STARTUP_TIMEOUT_MS });
    const startupErrors = await readErrors();
    if (startupErrors.length) throw new Error(`离线 OCR 页面加载失败：${startupErrors.join('; ')}`);

    // 提前加载运行库与模型：缺文件、模型损坏会在这里明确报错，而不是在逐页识别时才发现。
    await page.evaluate(() => (globalThis as unknown as { dualLayerOcr: { initialize: () => Promise<unknown> } }).dualLayerOcr.initialize());
  } catch (error) {
    const detailErrors = await readErrors();
    await close();
    const detail = detailErrors.length ? `（${detailErrors.join('; ')}）` : '';
    throw new Error(`文字识别引擎初始化失败：${error instanceof Error ? error.message : String(error)}${detail}`);
  }

  async function recognizePage(input: RecognizePageInput): Promise<DualLayerPdfText[]> {
    if (closed || !page) throw new Error('OCR 运行器已关闭');
    if (input.signal?.aborted) throw abortError();
    const id = String(++nextImageId);
    pageImages.set(id, input.image);
    const timeoutMs = input.timeoutMs ?? PAGE_OCR_TIMEOUT_MS;
    const request = {
      imageUrl: `http://127.0.0.1:${port}/page/${id}`,
      scale: input.scale,
      pageHeight: input.pageHeight,
      regions: input.regions,
      nativeTexts: input.nativeTexts,
    };
    const evaluation = page.evaluate(
      (payload) => (globalThis as unknown as {
        dualLayerOcr: { recognizePage: (request: typeof payload) => Promise<{ texts: DualLayerPdfText[] }> };
      }).dualLayerOcr.recognizePage(payload),
      request,
    );
    let timer: NodeJS.Timeout | null = null;
    let onAbort: (() => void) | null = null;
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`OCR 单页识别超时（${Math.round(timeoutMs / 1000)} 秒）`)), timeoutMs);
      onAbort = () => reject(abortError());
      input.signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const result = await Promise.race([evaluation, guard]);
      const texts = Array.isArray(result?.texts) ? result.texts : [];
      if (input.signal?.aborted) throw abortError();
      return texts;
    } catch (error) {
      const browserErrors = await readErrors();
      const detail = browserErrors.length ? `；${browserErrors[browserErrors.length - 1]}` : '';
      throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) input.signal?.removeEventListener('abort', onAbort);
      pageImages.delete(id);
    }
  }

  return {
    recognizePage,
    close: async () => {
      if (closed) return;
      await close();
    },
  };
}
