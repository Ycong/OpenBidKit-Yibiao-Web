/// <reference lib="dom" />
// 浏览器端离线 OCR 入口（服务端打包为 ocrPage.bundle.js 后由 ocrRuntime.ts 提供给 Chromium）。
// 页面暴露 window.dualLayerOcr：对一页的给定图片区域逐块识别，返回输出页面坐标下的文字。
import type { Rect } from './geometry';
import {
  isCoveredByNativeText,
  nativeTextBounds,
  ocrLineToText,
  regionToPixels,
  type Quad,
} from './ocrGeometry';
import { loadOcrEngine, type OcrEngine } from './ocrPageEngine';
import type { DualLayerPdfText } from './types';

export interface RecognizePageRequest {
  /** 200 dpi 整页渲染图的地址（同源 /page/<id>）。 */
  imageUrl: string;
  /** 渲染分辨率（像素/磅），例如 200/72。 */
  scale: number;
  /** 页面高度（磅）。 */
  pageHeight: number;
  /** 图片区域（磅，左上原点）。 */
  regions: Rect[];
  /** 这一页已有的正文文字，用来跳过与正文重叠的文字框。 */
  nativeTexts: DualLayerPdfText[];
}

export interface RecognizePageResult {
  texts: DualLayerPdfText[];
}

export interface DualLayerOcrApi {
  initialize(): Promise<{ version: string }>;
  recognizePage(request: RecognizePageRequest): Promise<RecognizePageResult>;
}

declare global {
  interface Window {
    dualLayerOcr?: DualLayerOcrApi;
    __dualOcrReady?: boolean;
    __dualOcrErrors?: string[];
  }
}

let enginePromise: Promise<OcrEngine> | null = null;
function getEngine(): Promise<OcrEngine> {
  if (!enginePromise) enginePromise = loadOcrEngine('/pkg/');
  return enginePromise;
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

async function recognizePage(request: RecognizePageRequest): Promise<RecognizePageResult> {
  const engine = await getEngine();
  const image = await loadImage(request.imageUrl);
  const pageCanvas = document.createElement('canvas');
  pageCanvas.width = image.naturalWidth;
  pageCanvas.height = image.naturalHeight;
  const pageContext = pageCanvas.getContext('2d') as CanvasRenderingContext2D;
  pageContext.drawImage(image, 0, 0);
  const nativeRects = request.nativeTexts.map(nativeTextBounds);
  const texts: DualLayerPdfText[] = [];

  for (const region of request.regions) {
    const pixels = regionToPixels(region, request.scale);
    const width = Math.min(pixels.width, pageCanvas.width - pixels.x);
    const height = Math.min(pixels.height, pageCanvas.height - pixels.y);
    if (!(width > 0) || !(height > 0)) continue;
    const regionCanvas = document.createElement('canvas');
    regionCanvas.width = width;
    regionCanvas.height = height;
    const context = regionCanvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(pageCanvas, pixels.x, pixels.y, width, height, 0, 0, width, height);

    // 区域像素坐标 → 输出页面坐标（磅，原点在左下角）
    const toPage = ([x, y]: [number, number]): [number, number] => [
      region.x + x / request.scale,
      request.pageHeight - (region.y + y / request.scale),
    ];
    const lines = await engine.recognize(regionCanvas, (quad: Quad) => isCoveredByNativeText(quad, nativeRects, toPage));
    for (const line of lines) {
      const text = ocrLineToText(line, { region, pageHeight: request.pageHeight, scale: request.scale });
      if (text) texts.push(text);
    }
  }
  return { texts };
}

window.dualLayerOcr = {
  async initialize() {
    try {
      const engine = await getEngine();
      void engine;
      return { version: '1' };
    } catch (error) {
      window.__dualOcrErrors = [...(window.__dualOcrErrors || []), error instanceof Error ? error.message : String(error)];
      throw error;
    }
  },
  recognizePage,
};
window.__dualOcrReady = true;
