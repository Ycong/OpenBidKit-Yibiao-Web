// Web 端 Word 布局测量（目录页码与页码引用）。
// 桌面版用 Electron 隐藏窗口加载 @docx-editor.dev/core 的浏览器导出做分页测量；
// Web 服务端用 playwright-core 启动 Chromium，在本地 HTTP 页面中加载同一布局包（预打包为
// wordLayoutPage.bundle.js，见 scripts/build-word-layout-page.mjs），读取目录书签（_Toc…）
// 与页码锚点（_YbP…）所在页。仅用于导出时的页码回填，不参与渲染输出。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { chromium, type Browser, type Page } from 'playwright-core';
import { resolveChromiumExecutable } from '../illustration/render';

const require = createRequire(import.meta.url);
const STARTUP_TIMEOUT_MS = 30000;
const BUNDLE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'wordLayoutPage.bundle.js');

export interface WordPageAnchors {
  pageCount: number;
  /** 各页显示的页码（通常从 1 起；前置页可能为空或不同）。 */
  pages: number[];
  /** [书签名, 物理页序号（0 起）]，只包含带指定前缀的书签。 */
  destinations: Array<[string, number]>;
}

export interface WordLayoutMeasurer {
  readWordPageAnchors(bytes: Buffer, prefix: string, options?: { signal?: AbortSignal }): Promise<WordPageAnchors>;
  /** 读取完整版式（页面/分栏/段落坐标），用于留白检测；测试替身可不实现。 */
  readLayout?(bytes: Buffer, options?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

function resolveCoreDistDir(): string {
  const candidates: string[] = [];
  try {
    const exportPath = require.resolve('@docx-editor.dev/core/export');
    candidates.push(path.dirname(exportPath));
  } catch {
    /* 继续按常见 node_modules 位置查找 */
  }
  candidates.push(
    path.resolve(process.cwd(), 'node_modules/@docx-editor.dev/core/dist'),
    path.resolve(process.cwd(), '../node_modules/@docx-editor.dev/core/dist'),
    path.resolve(process.cwd(), 'server/node_modules/@docx-editor.dev/core/dist'),
  );
  return candidates.find((candidate) => fs.existsSync(path.join(candidate, 'export.js')) && fs.existsSync(path.join(candidate, 'layout.js'))) || '';
}

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
window.__layoutErrors = [];
window.addEventListener('error', function (event) { window.__layoutErrors.push(event.message || '资源加载失败'); });
window.addEventListener('unhandledrejection', function (event) {
  window.__layoutErrors.push(String((event.reason && event.reason.message) || event.reason || '未知错误'));
});
</script>
<script type="module" src="/vendor/word-layout.bundle.js"></script>
</body></html>`;

function mimeForFile(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.json':
      return 'application/json; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

function getAbortError(signal: AbortSignal): Error {
  const error = new Error('Word 布局测量已取消');
  error.name = 'AbortError';
  return error;
}

/** 启动一个可复用的 Chromium 布局测量页；调用方用完后必须 close()。 */
export async function createWordLayoutMeasurer(options: { executablePath?: string } = {}): Promise<WordLayoutMeasurer> {
  const distDir = resolveCoreDistDir();
  if (!distDir) {
    throw new Error('未安装 Word 布局包 @docx-editor.dev/core（请在 server 目录执行 pnpm install）。');
  }
  if (!fs.existsSync(BUNDLE_FILE)) {
    throw new Error('缺少 Word 布局浏览器 bundle：请在 server 目录执行 npm run build:word-layout。');
  }
  const executablePath = options.executablePath || resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error('未找到可用的 Chromium/Chrome，无法测量 Word 页码：请设置 YIBIAO_CHROMIUM_EXECUTABLE 或在服务端安装 Chromium。');
  }

  const files = new Map<string, Buffer>();
  let nextFileId = 0;
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(PAGE_HTML);
        return;
      }
      if (url.pathname === '/vendor/word-layout.bundle.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        fs.createReadStream(BUNDLE_FILE).pipe(res);
        return;
      }
      if (url.pathname.startsWith('/vendor/')) {
        const relative = decodeURIComponent(url.pathname.slice('/vendor/'.length));
        const target = path.resolve(distDir, relative);
        if (!target.startsWith(`${path.resolve(distDir)}${path.sep}`) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': mimeForFile(target), 'Cache-Control': 'no-store' });
        fs.createReadStream(target).pipe(res);
        return;
      }
      if (url.pathname.startsWith('/file/')) {
        const id = url.pathname.slice('/file/'.length);
        const bytes = files.get(id);
        if (!bytes) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Length': String(bytes.length),
          'Cache-Control': 'no-store',
        });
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
  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const page: Page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const w = window as unknown as { __layoutReady?: boolean; __layoutErrors?: string[] };
      return w.__layoutReady === true || (Array.isArray(w.__layoutErrors) && w.__layoutErrors.length > 0);
    }, undefined, { timeout: STARTUP_TIMEOUT_MS });
    const startupErrors = await page.evaluate(() => {
      const w = window as unknown as { __layoutErrors?: string[] };
      return Array.isArray(w.__layoutErrors) ? w.__layoutErrors : [];
    });
    if (startupErrors.length) {
      throw new Error(`Word 布局引擎加载失败：${startupErrors.join('; ')}`);
    }
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      files.clear();
      try {
        await browser?.close();
      } catch {
        /* 浏览器已退出时忽略 */
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };
    return {
      async readWordPageAnchors(bytes: Buffer, prefix: string, readOptions: { signal?: AbortSignal } = {}): Promise<WordPageAnchors> {
        if (closed) throw new Error('Word 布局测量已关闭');
        const signal = readOptions.signal;
        if (signal?.aborted) throw getAbortError(signal);
        const id = String(++nextFileId);
        files.set(id, Buffer.from(bytes));
        const url = `http://127.0.0.1:${port}/file/${id}`;
        let onAbort: (() => void) | null = null;
        const abortPromise = new Promise<never>((_, reject) => {
          if (!signal) return;
          onAbort = () => reject(getAbortError(signal));
          signal.addEventListener('abort', onAbort, { once: true });
        });
        try {
          const result = await Promise.race([
            page.evaluate(({ docUrl, bookmarkPrefix }) => {
              const api = (window as unknown as { wordLayout?: { readAnchors: (url: string, prefix: string) => Promise<WordPageAnchors> } }).wordLayout;
              if (!api) throw new Error('Word 布局引擎未初始化');
              return api.readAnchors(docUrl, bookmarkPrefix);
            }, { docUrl: url, bookmarkPrefix: prefix }),
            abortPromise,
          ]);
          return result;
        } finally {
          files.delete(id);
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        }
      },
      async readLayout(bytes: Buffer, readOptions: { signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
        if (closed) throw new Error('Word 布局测量已关闭');
        const signal = readOptions.signal;
        if (signal?.aborted) throw getAbortError(signal);
        const id = String(++nextFileId);
        files.set(id, Buffer.from(bytes));
        const url = `http://127.0.0.1:${port}/file/${id}`;
        let onAbort: (() => void) | null = null;
        const abortPromise = new Promise<never>((_, reject) => {
          if (!signal) return;
          onAbort = () => reject(getAbortError(signal));
          signal.addEventListener('abort', onAbort, { once: true });
        });
        try {
          return await Promise.race([
            page.evaluate((docUrl) => {
              const api = (window as unknown as { wordLayout?: { readLayout?: (url: string) => Promise<Record<string, unknown>> } }).wordLayout;
              if (!api?.readLayout) throw new Error('Word 布局引擎不支持留白检测');
              return api.readLayout(docUrl);
            }, url),
            abortPromise,
          ]);
        } finally {
          files.delete(id);
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        }
      },
      close,
    };
  } catch (error) {
    try {
      await browser?.close();
    } catch {
      /* ignore */
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw error;
  }
}
