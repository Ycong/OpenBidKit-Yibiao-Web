// 暗标检查的彩色图片抽样与灰度转换（Web 版，替代桌面 Electron nativeImage）。
// 用 playwright-core 的 Chromium Canvas 解码 PNG/JPEG：逐像素算 RGB 通道差判断是否彩色，修复时转灰度。
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { resolveChromiumExecutable } from '../illustration/render';

interface ZipEntry {
  entryName: string;
  isDirectory: boolean;
  getData(): Buffer;
}
interface AdmZipInstance {
  getEntries(): ZipEntry[];
  updateFile(entry: ZipEntry, data: Buffer): void;
  toBuffer(): Buffer;
}
type AdmZipConstructor = new (input?: Buffer | string) => AdmZipInstance;
const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip') as AdmZipConstructor;

const SAMPLE_EDGE = 2048;
const CHANNEL_SPREAD = 40;
const COLOR_RATIO = 0.01;
const DECODABLE_IMAGE = /\.(png|jpe?g)$/i;

export interface ImageColorFact {
  part: string;
  color: boolean;
  color_ratio: number;
}

function normalizePartName(entryName: string): string {
  return String(entryName || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

async function withCanvasPage<T>(run: (page: import('playwright-core').Page) => Promise<T>): Promise<T> {
  const executablePath = resolveChromiumExecutable();
  if (!executablePath) {
    throw new Error('未找到可用的 Chromium/Chrome，无法检查彩色图片：请设置 YIBIAO_CHROMIUM_EXECUTABLE 或安装 Chromium');
  }
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body><canvas id="c"></canvas></body></html>');
    return await run(page);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function sampleImage(page: import('playwright-core').Page, dataUrl: string): Promise<number | null> {
  return page.evaluate(async ({ source, edge, spread }: { source: string; edge: number; spread: number }) => {
    try {
      const image = new Image();
      image.src = source;
      await image.decode();
      const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = document.querySelector('canvas') as HTMLCanvasElement;
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.clearRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);
      const data = context.getImageData(0, 0, width, height).data;
      let opaque = 0;
      let colorful = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] < 128) continue;
        opaque += 1;
        const red = data[index];
        const green = data[index + 1];
        const blue = data[index + 2];
        if (Math.max(red, green, blue) - Math.min(red, green, blue) > spread) colorful += 1;
      }
      return opaque ? colorful / opaque : 0;
    } catch {
      return null;
    }
  }, { source: dataUrl, edge: SAMPLE_EDGE, spread: CHANNEL_SPREAD });
}

/** 读取 docx 里的 PNG/JPEG 图片逐张抽样，返回 C# blind-check-inspect 需要的 image_facts。 */
export async function collectImageColorFacts(docxBuffer: Buffer): Promise<ImageColorFact[]> {
  const zip = new AdmZip(docxBuffer);
  const entries = zip.getEntries().filter((entry) => !entry.isDirectory && DECODABLE_IMAGE.test(entry.entryName) && !entry.entryName.startsWith('docProps/'));
  if (!entries.length) return [];
  return withCanvasPage(async (page) => {
    const facts: ImageColorFact[] = [];
    for (const entry of entries) {
      const part = normalizePartName(entry.entryName);
      const mime = /\.png$/i.test(part) ? 'image/png' : 'image/jpeg';
      const ratio = await sampleImage(page, `data:${mime};base64,${entry.getData().toString('base64')}`);
      if (ratio !== null) {
        facts.push({ part, color: ratio >= COLOR_RATIO, color_ratio: Number(ratio.toFixed(4)) });
      }
    }
    return facts;
  });
}

/** 把 docx 中指定 PNG/JPEG 图片转灰度，返回新的 docx 字节与实际转换的 part。 */
export async function writeGrayscaleCopy(docxBuffer: Buffer, parts: string[]): Promise<{ bytes: Buffer; converted: string[] }> {
  const wanted = new Set(parts.map(normalizePartName));
  const zip = new AdmZip(docxBuffer);
  const targets = zip.getEntries().filter((entry) => !entry.isDirectory && wanted.has(normalizePartName(entry.entryName)) && DECODABLE_IMAGE.test(entry.entryName));
  if (!targets.length) return { bytes: Buffer.from(docxBuffer), converted: [] };
  const converted: string[] = [];
  await withCanvasPage(async (page) => {
    for (const entry of targets) {
      const part = normalizePartName(entry.entryName);
      const isJpeg = /\.jpe?g$/i.test(part);
      const dataUrl = `data:${isJpeg ? 'image/jpeg' : 'image/png'};base64,${entry.getData().toString('base64')}`;
      const grayDataUrl = await page.evaluate(async ({ source, jpeg }: { source: string; jpeg: boolean }) => {
        try {
          const image = new Image();
          image.src = source;
          await image.decode();
          const canvas = document.querySelector('canvas') as HTMLCanvasElement;
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext('2d');
          if (!context) return null;
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          const data = pixels.data;
          for (let index = 0; index < data.length; index += 4) {
            const gray = Math.round(0.114 * data[index] + 0.587 * data[index + 1] + 0.299 * data[index + 2]);
            data[index] = gray;
            data[index + 1] = gray;
            data[index + 2] = gray;
          }
          context.putImageData(pixels, 0, 0);
          return canvas.toDataURL(jpeg ? 'image/jpeg' : 'image/png', 0.9);
        } catch {
          return null;
        }
      }, { source: dataUrl, jpeg: isJpeg });
      if (!grayDataUrl) continue;
      const base64 = grayDataUrl.replace(/^data:image\/[a-z]+;base64,/i, '');
      zip.updateFile(entry, Buffer.from(base64, 'base64'));
      converted.push(part);
    }
  });
  return { bytes: converted.length ? zip.toBuffer() : Buffer.from(docxBuffer), converted };
}
