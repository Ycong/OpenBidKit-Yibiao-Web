// 页眉页脚装饰栅格化（移植自桌面 client/electron/services/chromeAssetService.cjs 的 renderChromePngs）。
// 共享 SVG 生成器（./chrome）产出矢量装饰，这里用无头 Chromium 栅格化成 PNG 给 docx 嵌入。
// 装饰是 SVG 画的，但交付格式必须是 PNG：SVG 直嵌 Word 支持不确定，WebP 不是 OOXML 认可格式。
import { createHash } from 'node:crypto';
import { buildChrome } from './chrome/index.mjs';
import type { ChromeColors, ChromeLayout, ChromeTextLayout } from './chrome/index.mjs';
import { renderSvgToPng } from '../illustration/render';

/** 栅格化倍率：SVG 按 cm 尺寸生成，这里换算到 ~300dpi。 */
const RASTER_DPI = 300;
const CSS_DPI = 96;
const RASTER_SCALE = RASTER_DPI / CSS_DPI;

export interface RenderedChromePng {
  buffer: Buffer;
  widthCm: number;
  heightCm: number;
}

export interface RenderedChrome {
  header: RenderedChromePng | null;
  footer: RenderedChromePng | null;
  layout: ChromeLayout;
  textLayout: ChromeTextLayout;
  colors: ChromeColors;
}

function cmToCssPx(cm: number): number {
  return Math.max(1, Math.round((cm * CSS_DPI) / 2.54));
}

/** 栅格化结果缓存，键是 SVG 内容 hash（页眉页脚各一次，同一份 SVG 不重复截图）。 */
const pngMemo = new Map<string, Buffer>();
const PNG_MEMO_MAX = 16;

async function rasterizeSvg(svg: string, widthCm: number, heightCm: number): Promise<Buffer> {
  const key = createHash('sha256').update(svg).digest('hex');
  const cached = pngMemo.get(key);
  if (cached) return cached;
  const width = cmToCssPx(widthCm);
  const height = cmToCssPx(heightCm);
  const buffer = await renderSvgToPng(svg, { width, height, deviceScaleFactor: RASTER_SCALE });
  pngMemo.set(key, buffer);
  if (pngMemo.size > PNG_MEMO_MAX) {
    pngMemo.delete(pngMemo.keys().next().value as string);
  }
  return buffer;
}

/**
 * 生成一份页面配置对应的页眉/页脚装饰 PNG。
 * header/footer 为 null 表示无装饰（plain 样式或未启用），调用方不要创建图片部件。
 */
export async function renderChromePngs(pageConfig: Record<string, unknown>): Promise<RenderedChrome> {
  const chrome = buildChrome(pageConfig || {});
  const widthCm = chrome.layout.widthCm;
  const emit = async (svg: string | null, heightCm: number): Promise<RenderedChromePng | null> => {
    if (!svg || !(heightCm > 0)) return null;
    const buffer = await rasterizeSvg(svg, widthCm, heightCm);
    return { buffer, widthCm, heightCm };
  };
  return {
    header: await emit(chrome.headerSvg, chrome.layout.headerHeightCm),
    footer: await emit(chrome.footerSvg, chrome.layout.footerHeightCm),
    layout: chrome.layout,
    textLayout: chrome.textLayout,
    colors: chrome.colors,
  };
}

/** 清空装饰图缓存（测试用）。 */
export function clearChromePngMemoForTest(): void {
  pngMemo.clear();
}
