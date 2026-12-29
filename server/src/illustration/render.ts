// 服务端配图渲染基座：用无头 Chromium 把 HTML / SVG / Mermaid 源码栅格化为 PNG。
// 对应桌面版 localImageRenderService.cjs（Electron 隐藏窗口渲染）的 Web 侧替代：
//  - 浏览器由 playwright-core 驱动，不随包下载浏览器，按 环境变量 → playwright 默认路径 → 本机缓存 → 系统 Chrome 顺序解析。
//  - 每次渲染使用独立 BrowserContext，渲染结束即关闭，互不污染；浏览器实例懒启动、空闲自动关闭。
//  - 并发由 YIBIAO_RENDER_CONCURRENCY 控制（默认 2），空闲回收时间由 YIBIAO_RENDER_IDLE_TTL_MS 控制（默认 120000）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';

const DEFAULT_DEVICE_SCALE_FACTOR = 2;
const MAX_DEVICE_SCALE_FACTOR = 4;
const DEFAULT_BACKGROUND = '#ffffff';
const MERMAID_PADDING_PX = 16;
const MERMAID_MAX_WIDTH_PX = 1200;

const EXECUTABLE_NAMES = new Set([
  'chrome-headless-shell',
  'headless_shell',
  'chrome',
  'chromium',
  'Chromium',
  'Google Chrome for Testing',
  'Google Chrome',
  'Microsoft Edge',
]);

export interface RasterizeOptions {
  /** 画框宽（CSS 像素），必须为正整数 */
  width: number;
  /** 画框高（CSS 像素），必须为正整数 */
  height: number;
  /** 像素倍率，默认 2（与桌面 2 倍像素输出一致） */
  deviceScaleFactor?: number;
}

export interface MermaidRenderOptions {
  deviceScaleFactor?: number;
  /** 布局宽度上限（CSS 像素），默认 1200 */
  maxWidth?: number;
}

function positiveInt(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`渲染参数无效：${label}必须为正数`);
  }
  return Math.max(1, Math.round(num));
}

function normalizeScale(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_DEVICE_SCALE_FACTOR;
  return Math.min(MAX_DEVICE_SCALE_FACTOR, Math.max(1, num));
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getPlaywrightCacheRoot(): string {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ms-playwright');
  return path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'ms-playwright');
}

function findExecutableUnder(dir: string, depth = 0): string | null {
  if (depth > 5) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && EXECUTABLE_NAMES.has(entry.name) && isExecutableFile(full)) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findExecutableUnder(path.join(dir, entry.name), depth + 1);
    if (found) return found;
  }
  return null;
}

function findCachedChromium(): string | null {
  const cacheRoot = getPlaywrightCacheRoot();
  let dirs: string[];
  try {
    dirs = fs.readdirSync(cacheRoot).filter((name) => name.startsWith('chromium'));
  } catch {
    return null;
  }
  // 优先新版本：chromium_headless_shell-1260 这类目录名按版本号倒序。
  dirs.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const name of dirs) {
    const found = findExecutableUnder(path.join(cacheRoot, name));
    if (found) return found;
  }
  return null;
}

function systemChromeCandidates(): string[] {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    ];
  }
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean) as string[];
    return roots.flatMap((root) => [
      path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(root, 'Chromium', 'Application', 'chrome.exe'),
    ]);
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/snap/bin/chromium',
  ];
}

/** 解析可用的 Chromium/Chrome 可执行文件；找不到返回 null。 */
export function resolveChromiumExecutable(): string | null {
  const fromEnv = String(process.env.YIBIAO_CHROMIUM_EXECUTABLE || '').trim();
  if (fromEnv && isExecutableFile(fromEnv)) return fromEnv;

  try {
    const bundled = chromium.executablePath();
    if (bundled && isExecutableFile(bundled)) return bundled;
  } catch {
    /* playwright 默认路径不可用时继续回退 */
  }

  const cached = findCachedChromium();
  if (cached) return cached;

  for (const candidate of systemChromeCandidates()) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function isImageRendererAvailable(): boolean {
  return resolveChromiumExecutable() !== null;
}

// ── 浏览器生命周期 ──────────────────────────────────────────────────────────
let browserInstance: Browser | null = null;
let browserPromise: Promise<Browser> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let activeRenders = 0;
let closingPromise: Promise<void> | null = null;

function getIdleTtlMs(): number {
  const raw = Number(process.env.YIBIAO_RENDER_IDLE_TTL_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 120_000;
}

function getConcurrencyLimit(): number {
  const raw = Number(process.env.YIBIAO_RENDER_CONCURRENCY);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 2;
}

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleClose(): void {
  clearIdleTimer();
  const ttl = getIdleTtlMs();
  if (ttl <= 0 || activeRenders > 0) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (activeRenders === 0) void closeImageRenderer();
  }, ttl);
  idleTimer.unref?.();
}

async function launchBrowser(): Promise<Browser> {
  const executablePath = resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error(
      '未找到可用的 Chromium/Chrome：请设置环境变量 YIBIAO_CHROMIUM_EXECUTABLE，或在服务端执行 `pnpm exec playwright-core install chromium` 安装浏览器',
    );
  }
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--disable-dev-shm-usage', '--hide-scrollbars', '--force-color-profile=srgb'],
  });
  browser.on('disconnected', () => {
    if (browserInstance === browser) {
      browserInstance = null;
      browserPromise = null;
    }
  });
  return browser;
}

async function getBrowser(): Promise<Browser> {
  if (closingPromise) await closingPromise;
  if (browserInstance && browserInstance.isConnected()) {
    clearIdleTimer();
    return browserInstance;
  }
  if (!browserPromise) {
    browserPromise = launchBrowser().then((browser) => {
      browserInstance = browser;
      return browser;
    }).catch((error) => {
      browserPromise = null;
      throw error;
    });
  }
  return browserPromise;
}

/** 关闭浏览器实例（空闲回收、进程退出、测试清理用）。 */
export async function closeImageRenderer(): Promise<void> {
  clearIdleTimer();
  const browser = browserInstance;
  browserInstance = null;
  browserPromise = null;
  if (!browser) return;
  closingPromise = browser.close().catch(() => undefined).then(() => {
    closingPromise = null;
  });
  await closingPromise;
}

// ── 并发闸门 ────────────────────────────────────────────────────────────────
let runningSlots = 0;
const slotWaiters: Array<() => void> = [];

async function acquireRenderSlot(): Promise<void> {
  if (runningSlots < getConcurrencyLimit()) {
    runningSlots += 1;
    return;
  }
  await new Promise<void>((resolve) => slotWaiters.push(resolve));
  runningSlots += 1;
}

function releaseRenderSlot(): void {
  runningSlots = Math.max(0, runningSlots - 1);
  const next = slotWaiters.shift();
  if (next) next();
}

export async function withRenderPage<T>(options: { width: number; height: number; deviceScaleFactor: number }, runner: (page: Page) => Promise<T>): Promise<T> {
  await acquireRenderSlot();
  activeRenders += 1;
  clearIdleTimer();
  let context: Awaited<ReturnType<Browser['newContext']>> | null = null;
  try {
    const browser = await getBrowser();
    context = await browser.newContext({
      viewport: { width: options.width, height: options.height },
      deviceScaleFactor: options.deviceScaleFactor,
    });
    const page = await context.newPage();
    return await runner(page);
  } finally {
    try {
      await context?.close();
    } catch {
      /* context 关闭失败不影响结果 */
    }
    activeRenders = Math.max(0, activeRenders - 1);
    releaseRenderSlot();
    if (activeRenders === 0) scheduleIdleClose();
  }
}

export async function waitForFontsAndLayout(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await (document as Document & { fonts?: FontFaceSet }).fonts?.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

// ── HTML 渲染 ───────────────────────────────────────────────────────────────
function buildFixedFrameStyle(width: number, height: number, background: string): string {
  return `html, body { margin: 0 !important; padding: 0 !important; width: ${width}px !important; height: ${height}px !important; overflow: hidden !important; background: ${background} !important; }
#yibiao-capture-root { width: ${width}px; height: ${height}px; overflow: hidden; background: ${background}; }`;
}

function buildHtmlDocument(html: string, width: number, height: number, background: string): string {
  const style = buildFixedFrameStyle(width, height, background);
  const source = String(html || '').trim();
  // 完整文档：直接注入固定画框样式；片段：包进捕获容器。
  if (/<html[\s>]/i.test(source)) {
    if (/<head[\s>]/i.test(source)) {
      return source.replace(/<head([^>]*)>/i, `<head$1><style>${style}</style>`);
    }
    return source.replace(/<html([^>]*)>/i, `<html$1><head><style>${style}</style></head>`);
  }
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>${style}</style>
</head>
<body>
  <div id="yibiao-capture-root">${source}</div>
</body>
</html>`;
}

/** 渲染 HTML（片段或完整文档）为 PNG；画框固定为 width × height。 */
export async function renderHtmlToPng(html: string, options: RasterizeOptions & { backgroundColor?: string }): Promise<Buffer> {
  const width = positiveInt(options.width, '宽');
  const height = positiveInt(options.height, '高');
  const deviceScaleFactor = normalizeScale(options.deviceScaleFactor);
  const background = String(options.backgroundColor || DEFAULT_BACKGROUND);
  const document = buildHtmlDocument(html, width, height, background);
  return withRenderPage({ width, height, deviceScaleFactor }, async (page) => {
    await page.setContent(document, { waitUntil: 'load' });
    await waitForFontsAndLayout(page);
    return page.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height } });
  });
}

// ── SVG 渲染 ────────────────────────────────────────────────────────────────
// 与桌面 localImageRenderService.buildSvgDocument 对齐：固定画框、补齐 viewBox、校验可见图形。
function buildSvgDocument(svgSource: string, width: number, height: number): string {
  const cleaned = String(svgSource || '')
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .trim();
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    ${buildFixedFrameStyle(width, height, DEFAULT_BACKGROUND)}
    #yibiao-capture-root > svg {
      display: block;
      width: ${width}px;
      height: ${height}px;
      max-width: none;
      max-height: none;
    }
  </style>
</head>
<body>
  <div id="yibiao-capture-root">${cleaned}</div>
  <script>
    (() => {
      window.__yibiaoSvgError = '';
      const root = document.getElementById('yibiao-capture-root');
      const svgEl = root ? root.querySelector('svg') : null;
      if (!svgEl) {
        window.__yibiaoSvgError = 'SVG 源码缺少有效的根 <svg> 元素';
        return;
      }
      if (!svgEl.getAttribute('viewBox')) {
        const parseDim = (value) => {
          const n = parseFloat(String(value || '').replace('px', '').trim());
          return Number.isFinite(n) && n > 0 ? n : 0;
        };
        const rawW = parseDim(svgEl.getAttribute('width')) || ${width};
        const rawH = parseDim(svgEl.getAttribute('height')) || ${height};
        svgEl.setAttribute('viewBox', '0 0 ' + rawW + ' ' + rawH);
      }
      svgEl.setAttribute('width', '${width}');
      svgEl.setAttribute('height', '${height}');
      const hasVisible = Array.from(svgEl.querySelectorAll('path, rect, circle, ellipse, polygon, polyline, line, text, use, image')).some((el) => {
        if (el.closest('defs, clipPath, mask, pattern, marker, symbol')) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || 1) <= 0) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 && rect.height <= 0) return false;
        return !(el.tagName.toLowerCase() === 'rect' && rect.width >= ${width} * 0.9 && rect.height >= ${height} * 0.9);
      });
      if (!hasVisible) {
        window.__yibiaoSvgError = 'SVG 源码没有可渲染的可见图形内容';
      }
    })();
  </script>
</body>
</html>`;
}

/** 渲染 SVG 源码为 PNG；空 SVG / 缺根元素 / 无可见图形时抛错。 */
export async function renderSvgToPng(svgSource: string, options: RasterizeOptions): Promise<Buffer> {
  const width = positiveInt(options.width, '宽');
  const height = positiveInt(options.height, '高');
  const deviceScaleFactor = normalizeScale(options.deviceScaleFactor);
  const document = buildSvgDocument(svgSource, width, height);
  return withRenderPage({ width, height, deviceScaleFactor }, async (page) => {
    await page.setContent(document, { waitUntil: 'load' });
    const svgError = await page.evaluate(() => String((window as unknown as { __yibiaoSvgError?: string }).__yibiaoSvgError || ''));
    if (svgError) throw new Error(svgError);
    await waitForFontsAndLayout(page);
    return page.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height } });
  });
}

// ── Mermaid 渲染 ────────────────────────────────────────────────────────────
let mermaidBundlePromise: Promise<string> | null = null;

function loadMermaidBundle(): Promise<string> {
  if (!mermaidBundlePromise) {
    mermaidBundlePromise = (async () => {
      const { createRequire } = await import('node:module');
      const require = createRequire(import.meta.url);
      const bundlePath = require.resolve('mermaid/dist/mermaid.min.js');
      return fs.readFileSync(bundlePath, 'utf8');
    })();
  }
  return mermaidBundlePromise;
}

/** 本地渲染 Mermaid 图（替代 mermaid.ink 远程转换），返回白底 PNG。 */
export async function renderMermaidToPng(code: string, options: MermaidRenderOptions = {}): Promise<Buffer> {
  const value = String(code || '').replace(/\r\n/g, '\n').trim();
  if (!value) throw new Error('Mermaid 源码为空');
  const deviceScaleFactor = normalizeScale(options.deviceScaleFactor);
  const maxWidth = positiveInt(options.maxWidth ?? MERMAID_MAX_WIDTH_PX, '最大宽度');
  const bundleSource = await loadMermaidBundle();

  return withRenderPage({ width: maxWidth, height: 800, deviceScaleFactor }, async (page) => {
    await page.setContent(
      `<!DOCTYPE html><html><head><meta charset="utf-8" /><style>html,body{margin:0;padding:0;background:#ffffff;}#yibiao-mermaid-root{display:inline-block;padding:${MERMAID_PADDING_PX}px;background:#ffffff;}</style></head><body><div id="yibiao-mermaid-root"></div></body></html>`,
      { waitUntil: 'load' },
    );
    await page.addScriptTag({ content: bundleSource });
    const size = await page.evaluate(async ({ code, maxWidth }) => {
      const mermaid = (window as unknown as { mermaid?: { initialize: (config: Record<string, unknown>) => void; render: (id: string, code: string) => Promise<{ svg: string }> } }).mermaid;
      if (!mermaid) throw new Error('Mermaid 脚本未加载');
      mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict', flowchart: { htmlLabels: true } });
      const result = await mermaid.render(`yibiao-mermaid-${Date.now()}`, code);
      const root = document.getElementById('yibiao-mermaid-root');
      if (!root) throw new Error('Mermaid 渲染容器缺失');
      root.innerHTML = result.svg;
      const svgEl = root.querySelector('svg');
      if (!svgEl) throw new Error('Mermaid 未返回有效的 SVG');
      svgEl.style.maxWidth = 'none';
      let rect = svgEl.getBoundingClientRect();
      // 超宽图按最大宽度等比缩小，避免被画框裁切。
      if (rect.width > maxWidth) {
        svgEl.style.width = `${maxWidth}px`;
        svgEl.style.height = 'auto';
        rect = svgEl.getBoundingClientRect();
      }
      return { width: Math.max(1, Math.ceil(rect.width)), height: Math.max(1, Math.ceil(rect.height)) };
    }, { code: value, maxWidth });

    const viewportWidth = Math.min(maxWidth + MERMAID_PADDING_PX * 2, size.width + MERMAID_PADDING_PX * 2);
    const viewportHeight = size.height + MERMAID_PADDING_PX * 2;
    await page.setViewportSize({ width: viewportWidth, height: viewportHeight });
    await waitForFontsAndLayout(page);
    return page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: viewportWidth, height: viewportHeight } });
  });
}

// ── 正文配图画框（与桌面 localImageRenderService 一致）────────────────────────
/** 正文配图统一设计宽度，生成 Prompt 与渲染画框共用；导出 Word 时再等比缩小。 */
export const DESIGN_WIDTH = 1240;
/** 画框比例 → 设计高度（1240 × H）。 */
export const FRAME_HEIGHTS = { square: 1240, wide: 827, tall: 1653, panorama: 698 } as const;
export type FrameSize = keyof typeof FRAME_HEIGHTS;

export function isFrameSize(value: unknown): value is FrameSize {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FRAME_HEIGHTS, value);
}

export function frameHeightOf(frameSize: string): number {
  if (!isFrameSize(frameSize)) throw new Error(`配图画框比例无效：${frameSize || '空'}`);
  return FRAME_HEIGHTS[frameSize];
}

/** 按正文画框（1240 × H）渲染纯静态 SVG，默认 2 倍像素输出。 */
export async function renderSvgFrameToPng(svg: string, frameSize: FrameSize, options: { deviceScaleFactor?: number } = {}): Promise<Buffer> {
  return renderSvgToPng(svg, { width: DESIGN_WIDTH, height: frameHeightOf(frameSize), deviceScaleFactor: options.deviceScaleFactor ?? 2 });
}
