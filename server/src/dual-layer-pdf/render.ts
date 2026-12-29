// PDF 页面渲染与 Word→PDF 转换（服务端替代桌面 Electron 隐藏窗口 + 本机 Office）。
// - PDF 页面：复用随镜像打包的 mutool（mutool draw），与桌面 pdfMutoolRendererTool 相同的命令风格。
// - Word→PDF：使用 LibreOffice 无头模式（桌面依次尝试 Word/WPS/LibreOffice，Web 只有 LibreOffice 可自动化）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { resolveMutoolPath } from '../document/pdfToDocx';
import { resolveChromiumExecutable } from '../illustration/render';

export const RENDER_DPI = 150;
export const OCR_DPI = 200;
export const MAX_PDF_PAGES = 500;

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

function findOnPath(names: string[]): string {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const name of names) {
    if (path.isAbsolute(name) && isExecutableFile(name)) return name;
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return '';
}

/** 解析 LibreOffice 可执行文件：YIBIAO_LIBREOFFICE_PATH → PATH → 常见安装位置。 */
export function resolveLibreOfficePath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.YIBIAO_LIBREOFFICE_PATH || '').trim();
  if (configured && isExecutableFile(configured)) return configured;
  const names = process.platform === 'win32'
    ? ['soffice.exe', 'soffice.com']
    : ['soffice', 'libreoffice'];
  const found = findOnPath(names);
  if (found) return found;
  const candidates = process.platform === 'darwin'
    ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
    : [
        '/usr/bin/libreoffice',
        '/usr/bin/soffice',
        '/usr/local/bin/soffice',
        '/opt/libreoffice/program/soffice',
        '/opt/libreoffice7.6/program/soffice',
      ];
  return candidates.find((candidate) => isExecutableFile(candidate)) || '';
}

export interface RenderEnvironment {
  mutool: { available: boolean; path: string };
  chromium: { available: boolean; path: string };
  libreoffice: { available: boolean; path: string; label: string };
}

export function getRenderEnvironment(): RenderEnvironment {
  let mutoolPath = '';
  try {
    const candidate = resolveMutoolPath();
    mutoolPath = isExecutableFile(candidate) ? candidate : '';
  } catch {
    mutoolPath = '';
  }
  const chromiumPath = resolveChromiumExecutable() || '';
  const libreofficePath = resolveLibreOfficePath();
  return {
    mutool: { available: Boolean(mutoolPath), path: mutoolPath },
    chromium: { available: Boolean(chromiumPath), path: chromiumPath },
    libreoffice: { available: Boolean(libreofficePath), path: libreofficePath, label: libreofficePath ? 'LibreOffice' : '' },
  };
}

function abortError(): Error {
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

export function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError');
}

interface RunProcessOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  cwd?: string;
}

function runProcess(command: string, args: string[], options: RunProcessOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: options.cwd });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error: Error | null, result?: { stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(result as { stdout: string; stderr: string });
    };
    const onAbort = () => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(abortError());
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(new Error(`命令执行超时：${path.basename(command)}`));
    }, options.timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk) => { stdout += String(chunk || ''); });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk || ''); });
    child.on('error', (error) => finish(error instanceof Error ? error : new Error(String(error))));
    child.on('close', (code) => {
      if (code === 0) finish(null, { stdout, stderr });
      else finish(new Error(`命令执行失败(${code})：${path.basename(command)}\n${(stderr || stdout).trim().slice(0, 1000)}`));
    });
  });
}

export interface RenderPdfOptions {
  pdfPath: string;
  outputDir: string;
  dpi?: number;
  signal?: AbortSignal;
  /** 允许注入，测试用假命令。 */
  command?: string;
  timeoutMs?: number;
  /** 允许注入 PNG→JPEG 转换（测试用假转换；默认使用无头 Chromium Canvas）。 */
  transcode?: (pngPaths: string[], options: { signal?: AbortSignal; quality: number }) => Promise<string[]>;
}

/**
 * 用 Chromium Canvas 把 PNG 逐页转成 JPEG（质量 0.85）。
 * mutool draw 不支持 JPEG 输出（官方支持 png/pnm/pam 等），因此渲染后统一在这里转码。
 */
export async function transcodePngPagesToJpeg(
  pngPaths: string[],
  options: { signal?: AbortSignal; quality?: number; executablePath?: string } = {},
): Promise<string[]> {
  const executablePath = options.executablePath || resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error('未找到可用的 Chromium/Chrome，无法把 PDF 页面 PNG 转为 JPEG：请设置 YIBIAO_CHROMIUM_EXECUTABLE 或在服务端安装 Chromium。');
  }
  const quality = Math.max(0.1, Math.min(1, options.quality ?? 0.85));
  if (options.signal?.aborted) throw abortError();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const onAbort = () => { void browser.close().catch(() => undefined); };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    const jpegPaths: string[] = [];
    for (const pngPath of pngPaths) {
      if (options.signal?.aborted) throw abortError();
      const pngBytes = await fs.promises.readFile(pngPath);
      let base64 = '';
      try {
        base64 = await page.evaluate(async ({ data, imageQuality }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Canvas 2D 不可用');
          context.fillStyle = '#ffffff';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0);
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', imageQuality));
          if (!blob) throw new Error('页面 JPEG 生成失败');
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let binary = '';
          for (let index = 0; index < bytes.length; index += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
          }
          return btoa(binary);
        }, { data: pngBytes.toString('base64'), imageQuality: quality });
      } catch (error) {
        if (options.signal?.aborted) throw abortError();
        throw new Error(`PDF 页面 PNG 转 JPEG 失败（${path.basename(pngPath)}）：${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      const jpegPath = pngPath.replace(/\.png$/i, '.jpg');
      await fs.promises.writeFile(jpegPath, Buffer.from(base64, 'base64'));
      await fs.promises.rm(pngPath, { force: true });
      jpegPaths.push(jpegPath);
    }
    return jpegPaths;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    await browser.close().catch(() => undefined);
  }
}

/**
 * 用 mutool 把 PDF 逐页渲染成 PNG，再用 Chromium 转成 JPEG（page-00001.jpg…），返回按页序排列的文件路径。
 */
export async function renderPdfPages(options: RenderPdfOptions): Promise<string[]> {
  const command = options.command || resolveMutoolPath();
  if (!fs.existsSync(command)) {
    const error = new Error(`未找到 PDF 渲染工具 mutool：${command}（请设置 YIBIAO_MUTOOL_PATH）`) as Error & { code?: string };
    error.code = 'MUTOOL_MISSING';
    throw error;
  }
  const dpi = options.dpi || RENDER_DPI;
  await fs.promises.mkdir(options.outputDir, { recursive: true });
  const pattern = path.join(options.outputDir, 'page-%05d.png');
  try {
    await runProcess(command, ['draw', '-r', String(dpi), '-o', pattern, options.pdfPath], {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 5 * 60 * 1000,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error(`渲染 PDF 页面失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const pngFiles = (await fs.promises.readdir(options.outputDir))
    .filter((name) => /^page-\d+\.png$/i.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((name) => path.join(options.outputDir, name));
  if (!pngFiles.length) throw new Error('PDF 未渲染出任何有效页面');
  const transcode = options.transcode || transcodePngPagesToJpeg;
  try {
    return await transcode(pngFiles, { signal: options.signal, quality: 0.85 });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error(`PDF 页面转 JPEG 失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

export interface OfficeConvertOptions {
  signal?: AbortSignal;
  command?: string;
  timeoutMs?: number;
}

export interface OfficeConvertResult {
  pdfPath: string;
  label: string;
}

/** 用 LibreOffice 无头模式把 doc/docx/wps 转为 PDF。 */
export async function convertOfficeToPdf(sourcePath: string, workDir: string, options: OfficeConvertOptions = {}): Promise<OfficeConvertResult> {
  const command = options.command || resolveLibreOfficePath();
  if (!command || !fs.existsSync(command)) {
    const error = new Error('未找到 LibreOffice，无法把 Word 转为 PDF。请上传 PDF 文件，或在服务端安装 LibreOffice 并设置 YIBIAO_LIBREOFFICE_PATH。') as Error & { code?: string };
    error.code = 'LIBREOFFICE_MISSING';
    throw error;
  }
  const outDir = path.join(workDir, 'office-pdf');
  const profileDir = path.join(workDir, 'lo-profile');
  await fs.promises.mkdir(outDir, { recursive: true });
  await fs.promises.mkdir(profileDir, { recursive: true });
  const args = [
    '--headless',
    '--norestore',
    '--nologo',
    '--nodefault',
    '--nolockcheck',
    `-env:UserInstallation=${pathToFileUrl(profileDir)}`,
    '--convert-to',
    'pdf',
    '--outdir',
    outDir,
    sourcePath,
  ];
  try {
    await runProcess(command, args, { signal: options.signal, timeoutMs: options.timeoutMs ?? 3 * 60 * 1000 });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new Error(`Word 转 PDF 失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const expected = path.join(outDir, `${path.parse(sourcePath).name}.pdf`);
  const pdfPath = fs.existsSync(expected)
    ? expected
    : (await fs.promises.readdir(outDir)).filter((name) => name.toLowerCase().endsWith('.pdf')).map((name) => path.join(outDir, name))[0];
  if (!pdfPath || !fs.existsSync(pdfPath)) throw new Error('LibreOffice 未生成 PDF 文件');
  const header = Buffer.alloc(5);
  const handle = await fs.promises.open(pdfPath, 'r');
  try {
    await handle.read(header, 0, 5, 0);
  } finally {
    await handle.close();
  }
  if (header.toString('latin1') !== '%PDF-') throw new Error('LibreOffice 生成的文件不是有效 PDF');
  return { pdfPath, label: 'LibreOffice' };
}

function pathToFileUrl(filePath: string): string {
  const normalized = path.resolve(filePath).replace(/\\/g, '/');
  return `file://${normalized.startsWith('/') ? '' : '/'}${encodeURI(normalized).replace(/#/g, '%23')}`;
}

/** 创建独立临时工作目录（调用方负责清理）。 */
export async function createWorkDir(prefix = 'yibiao-dual-layer-pdf-'): Promise<string> {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
}
