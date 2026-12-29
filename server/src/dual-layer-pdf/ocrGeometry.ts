// OCR 几何换算（移植自桌面 worker/ocr/pageOcr.ts 与 geometry.ts），纯函数、无 DOM 依赖，可在 Node 中单测。
import { intersectRect, type Rect } from './geometry';
import type { DualLayerPdfText } from './types';

export type Point = [number, number];
/** 文字行的四个角（图片像素），顺序为左上、右上、右下、左下（按阅读方向）。 */
export type Quad = [Point, Point, Point, Point];

export interface OcrLine {
  text: string;
  score: number;
  quad: Quad;
}

export function boundsOf(points: Point[]): Rect {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** 正文文字在输出页面坐标（原点在左下角）中的外接矩形。 */
export function nativeTextBounds(text: Pick<DualLayerPdfText, 'matrix' | 'advance'>): Rect {
  const [a, b, c, d, e, f] = text.matrix;
  const scale = Math.hypot(a, b) || 1;
  const along: Point = [(a / scale) * text.advance, (b / scale) * text.advance];
  return boundsOf([[e, f], [e + along[0], f + along[1]], [e + c, f + d], [e + along[0] + c, f + along[1] + d]]);
}

/** 文字框被已有正文文字覆盖的比例达到阈值时跳过识别（如压在图片上的文本框）。 */
export const NATIVE_TEXT_COVERAGE = 0.5;

export function isCoveredByNativeText(quad: Quad, nativeRects: Rect[], toOutputPage: (point: Point) => Point): boolean {
  const box = boundsOf(quad.map(toOutputPage));
  const area = box.width * box.height;
  if (!(area > 0)) return true;
  const covered = nativeRects.reduce((sum, rect) => {
    const overlap = intersectRect(box, rect);
    return overlap ? sum + overlap.width * overlap.height : sum;
  }, 0);
  return covered / area >= NATIVE_TEXT_COVERAGE;
}

/**
 * 把 OCR 文字行（区域像素坐标）换算为可直接写进文字层的不可见文字。
 * region 是该区域在页面（scale=1 视口，原点左上、单位磅）中的位置；scale 是 OCR 渲染分辨率（像素/磅）。
 */
export function ocrLineToText(line: OcrLine, options: {
  region: Rect;
  pageHeight: number;
  scale: number;
}): DualLayerPdfText | null {
  const { region, pageHeight, scale } = options;
  const toPage = ([x, y]: Point): Point => [region.x + x / scale, pageHeight - (region.y + y / scale)];
  const [topLeft, , bottomRight, bottomLeft] = line.quad.map(toPage);
  const advance = Math.hypot(bottomRight[0] - bottomLeft[0], bottomRight[1] - bottomLeft[1]);
  const fontSize = Math.hypot(topLeft[0] - bottomLeft[0], topLeft[1] - bottomLeft[1]);
  if (!(advance > 0) || !(fontSize > 0)) return null;
  // 文字矩阵：x 轴沿文字行底边、y 轴指向行顶，原点在行的左下角，字高等于行高。
  return {
    text: line.text,
    matrix: [
      ((bottomRight[0] - bottomLeft[0]) / advance) * fontSize,
      ((bottomRight[1] - bottomLeft[1]) / advance) * fontSize,
      topLeft[0] - bottomLeft[0],
      topLeft[1] - bottomLeft[1],
      bottomLeft[0],
      bottomLeft[1],
    ],
    advance,
  };
}

/** 把页面上的区域（磅，左上原点）换算成 OCR 渲染图像素矩形。 */
export function regionToPixels(region: Rect, scale: number): Rect {
  return {
    x: Math.max(0, Math.floor(region.x * scale)),
    y: Math.max(0, Math.floor(region.y * scale)),
    width: Math.max(1, Math.ceil(region.width * scale)),
    height: Math.max(1, Math.ceil(region.height * scale)),
  };
}
