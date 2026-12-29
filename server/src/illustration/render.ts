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

// ── HTML 正文配图画框（与桌面 localImageRenderService.buildHtmlDocument 一致）──
/** HTML 配图画布四周统一内边距（CSS 像素）。 */
export const HTML_FRAME_PADDING = 40;
/** HTML 配图正文最小字号（质检阈值）。 */
export const HTML_FRAME_MIN_FONT_SIZE = 24;

/** body 本身作为固定画布，保留生成源码的 Flex/Grid 父子关系。 */
export function buildHtmlFrameDocument(html: string, height: number): string {
  const source = String(html || '').trim();
  const styleTag = `<style id="yibiao-capture-style">
html, body {
  margin: 0 !important;
  width: ${DESIGN_WIDTH}px !important;
  min-width: ${DESIGN_WIDTH}px !important;
  max-width: ${DESIGN_WIDTH}px !important;
  height: ${height}px !important;
  min-height: ${height}px !important;
  max-height: ${height}px !important;
  overflow: visible !important;
  box-sizing: border-box !important;
}
html { padding: 0 !important; background: #ffffff; }
body { padding: ${HTML_FRAME_PADDING}px !important; }
*, *::before, *::after { box-sizing: border-box; }
img, svg, canvas, video { max-width: 100%; height: auto; }
</style>`;
  if (/<html[\s>]/i.test(source)) {
    if (/<\/head>/i.test(source)) return source.replace(/<\/head>/i, `<meta charset="utf-8">${styleTag}</head>`);
    return source.replace(/<html([^>]*)>/i, `<html$1><head><meta charset="utf-8">${styleTag}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${styleTag}</head><body>${source}</body></html>`;
}

/** 构造版面质检脚本（字符串形式注入页面执行，避免打包器注入的辅助函数在页面上下文不可用）。 */
function buildHtmlLayoutProbeScript(): string {
  return `(() => {
  const root = document.body;
  if (!root) return ['未找到截图画布'];
  const issues = [];
  const add = (value) => { if (value && !issues.includes(value) && issues.length < 12) issues.push(value); };
  const visible = (element) => {
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0;
  };
  const label = (element) => {
    const tag = (element.tagName || '元素').toLowerCase();
    const className = String(element.className || '').trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.');
    return className ? tag + '.' + className : tag;
  };
  const related = (left, right) => left === right || left.contains(right) || right.contains(left);
  const canvasRect = root.getBoundingClientRect();
  const padding = getComputedStyle(root);
  const rootRect = {
    left: canvasRect.left + parseFloat(padding.paddingLeft),
    right: canvasRect.right - parseFloat(padding.paddingRight),
    top: canvasRect.top + parseFloat(padding.paddingTop),
    bottom: canvasRect.bottom - parseFloat(padding.paddingBottom),
  };
  const minFontSize = ${HTML_FRAME_MIN_FONT_SIZE};
  const textEntries = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    const element = node.parentElement;
    if (!element || !visible(element) || ['script', 'style', 'noscript'].includes(element.tagName.toLowerCase())) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
    if (rects.length) textEntries.push({ element, rects });
  }
  const hasInvalidTransform = (transform) => {
    if (!transform || transform === 'none') return false;
    const match = transform.match(/^matrix\\(([^)]+)\\)$/);
    if (match) {
      const values = match[1].split(',').map(Number);
      return values.length !== 6 || Math.abs(values[1]) > 0.01 || Math.abs(values[2]) > 0.01 || values[0] < 0 || values[3] < 0
        || Math.abs(Math.abs(values[0]) - 1) > 0.01 || Math.abs(Math.abs(values[3]) - 1) > 0.01;
    }
    const matrix3d = transform.match(/^matrix3d\\(([^)]+)\\)$/);
    if (matrix3d) {
      const values = matrix3d[1].split(',').map(Number);
      return values.length !== 16 || Math.abs(values[1]) > 0.01 || Math.abs(values[4]) > 0.01 || Math.abs(values[0] - 1) > 0.01
        || Math.abs(values[5] - 1) > 0.01 || values[0] < 0 || values[5] < 0;
    }
    return true;
  };
  for (const entry of textEntries) {
    for (let element = entry.element; element && element !== root.parentElement; element = element.parentElement) {
      const style = getComputedStyle(element);
      if (hasInvalidTransform(style.transform)) { add('文字存在旋转、倒置、镜像或缩放变形：' + label(element)); break; }
      if (style.position === 'fixed' || style.position === 'sticky') { add('文字使用固定或粘性定位，截图布局不稳定：' + label(element)); break; }
    }
    const fontSize = parseFloat(getComputedStyle(entry.element).fontSize || '0');
    if (fontSize > 0 && fontSize < minFontSize) add('文字字号过小：' + label(entry.element) + ' 为 ' + fontSize + 'px，至少需要 ' + minFontSize + 'px');
    for (const rect of entry.rects) {
      if (rect.left < rootRect.left - 1 || rect.right > rootRect.right + 1 || rect.top < rootRect.top - 1 || rect.bottom > rootRect.bottom + 1) {
        add('文字超出截图画布：' + label(entry.element));
        break;
      }
      for (let element = entry.element; element && element !== root.parentElement; element = element.parentElement) {
        const style = getComputedStyle(element);
        const clipsX = ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowX);
        const clipsY = ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowY);
        const box = element.getBoundingClientRect();
        if ((clipsX && (rect.left < box.left - 1 || rect.right > box.right + 1)) || (clipsY && (rect.top < box.top - 1 || rect.bottom > box.bottom + 1))) {
          add('文字被容器裁切：' + label(element));
          break;
        }
        if (style.textOverflow === 'ellipsis' && element.scrollWidth > element.clientWidth + 1) {
          add('文字被省略截断：' + label(element));
          break;
        }
      }
    }
  }
  for (let index = 0; index < textEntries.length; index += 1) {
    for (let next = index + 1; next < textEntries.length; next += 1) {
      const left = textEntries[index];
      const right = textEntries[next];
      if (related(left.element, right.element) || left.element === right.element) continue;
      const overlaps = left.rects.some((a) => right.rects.some((b) => {
        const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return width * height >= Math.max(8, Math.min(a.width * a.height, b.width * b.height) * 0.2);
      }));
      if (overlaps) add('文字内容发生重叠：' + label(left.element) + ' 与 ' + label(right.element));
    }
  }
  for (const entry of textEntries) {
    const rect = entry.rects[0];
    const points = [[rect.left + rect.width / 2, rect.top + rect.height / 2], [rect.left + Math.min(3, rect.width / 2), rect.top + rect.height / 2]];
    for (const [x, y] of points) {
      if (x < rootRect.left || x > rootRect.right || y < rootRect.top || y > rootRect.bottom) continue;
      const top = document.elementsFromPoint(x, y).find((element) => element !== document.documentElement && element !== document.body);
      if (!top || related(top, entry.element) || !visible(top)) continue;
      const style = getComputedStyle(top);
      const background = style.backgroundImage !== 'none'
        || !/^rgba?\\([^)]*,\\s*0\\)$/.test(style.backgroundColor)
        || ['img', 'svg', 'canvas', 'video'].includes(top.tagName.toLowerCase());
      if (background) { add('文字被前景元素遮挡：' + label(entry.element) + ' 被 ' + label(top) + ' 覆盖'); break; }
    }
  }
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (!visible(element)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0
      && (rect.left < rootRect.left - 1 || rect.right > rootRect.right + 1 || rect.top < rootRect.top - 1 || rect.bottom > rootRect.bottom + 1)) {
      add('元素超出画布内容区域：' + label(element));
    }
  }
  if (!textEntries.length && !root.querySelector('img,svg,canvas,video')) add('截图画布没有可见内容');
  return issues;
})()`;
}

/** 在最终截图前用浏览器实际排版结果检查 HTML 配图的文字越界、重叠、遮挡与字号问题。 */
async function probeHtmlLayoutIssues(page: Page): Promise<string[]> {
  const result = await page.evaluate(buildHtmlLayoutProbeScript());
  return Array.isArray(result) ? result.map((issue) => String(issue || '').trim()).filter(Boolean) : [];
}

export interface HtmlFrameRenderResult {
  buffer: Buffer;
  width: number;
  height: number;
  layoutIssues: string[];
}

/** 按正文画框（1240 × H，body 含 40px 内边距）渲染 HTML 配图，默认 2 倍像素输出；返回版面检查问题列表。 */
export async function renderHtmlFrameToPng(
  html: string,
  frameSize: FrameSize,
  options: { deviceScaleFactor?: number; checkLayout?: boolean } = {},
): Promise<HtmlFrameRenderResult> {
  const width = DESIGN_WIDTH;
  const height = frameHeightOf(frameSize);
  const deviceScaleFactor = normalizeScale(options.deviceScaleFactor ?? 2);
  const documentHtml = buildHtmlFrameDocument(html, height);
  return withRenderPage({ width, height, deviceScaleFactor }, async (page) => {
    await page.setContent(documentHtml, { waitUntil: 'load' });
    await waitForFontsAndLayout(page);
    const layoutIssues = options.checkLayout === false ? [] : await probeHtmlLayoutIssues(page);
    const buffer = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width, height } });
    return { buffer, width, height, layoutIssues };
  });
}

// ── 生成图压缩（与桌面 imageCompression.cjs 一致：≤1920×2880、统一转 JPEG、透明铺白）──
export const COMPRESSED_IMAGE_MAX_WIDTH = 1920;
export const COMPRESSED_IMAGE_MAX_HEIGHT = 2880;
export const COMPRESSED_IMAGE_JPEG_QUALITY = 0.9;

export interface CompressedImage {
  buffer: Buffer;
  /** 不带点的扩展名 */
  extension: string;
  width?: number;
  height?: number;
}

/**
 * 生成图落盘前压缩：超出上限按原比例缩小并统一转 JPEG（quality 90、透明铺白）；GIF 或无法解码时原样返回。
 * 复用 Chromium canvas 解码/编码，避免引入原生图像依赖。
 */
export async function compressGeneratedImage(buffer: Buffer, extension: string): Promise<CompressedImage> {
  const ext = String(extension || 'png').toLowerCase().replace(/^\./, '') || 'png';
  if (ext === 'gif' || !buffer?.length) return { buffer, extension: ext };
  if (!isImageRendererAvailable()) return { buffer, extension: ext };
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  try {
    const result = await withRenderPage({ width: 64, height: 64, deviceScaleFactor: 1 }, async (page) => page.evaluate(async ({ dataUrl, maxWidth, maxHeight, quality }) => {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      if (!width || !height) return null;
      const scale = Math.min(1, maxWidth / width, maxHeight / height);
      const targetWidth = Math.max(1, Math.round(width * scale));
      const targetHeight = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetWidth, targetHeight);
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
      return { dataUrl: canvas.toDataURL('image/jpeg', quality), width: targetWidth, height: targetHeight };
    }, {
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
      maxWidth: COMPRESSED_IMAGE_MAX_WIDTH,
      maxHeight: COMPRESSED_IMAGE_MAX_HEIGHT,
      quality: COMPRESSED_IMAGE_JPEG_QUALITY,
    }));
    if (!result) return { buffer, extension: ext };
    const base64 = result.dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    return { buffer: Buffer.from(base64, 'base64'), extension: 'jpg', width: result.width, height: result.height };
  } catch {
    return { buffer, extension: ext };
  }
}
