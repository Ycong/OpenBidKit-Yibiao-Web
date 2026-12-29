// 用 pdfjs-dist 读取 PDF 的文字位置、图片区域和书签（移植自桌面 workerMain.ts / imageRegions.ts）。
// 不需要浏览器或 canvas：文字提取与绘制指令解析都在 Node 中完成，渲染交给 mutool。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  IDENTITY_MATRIX,
  intersectRect,
  mergeOverlappingRects,
  multiplyMatrix,
  unitSquareBounds,
  type Matrix,
  type Rect,
} from './geometry';
import type { DualLayerPdfOutlineNode, DualLayerPdfText, PdfPageContent, PdfProbe } from './types';

const require = createRequire(import.meta.url);

function resolvePdfjsDistDir(): string {
  const candidates: string[] = [];
  try {
    candidates.push(path.dirname(require.resolve('pdfjs-dist/package.json')));
  } catch {
    /* 继续按常见 node_modules 位置查找 */
  }
  candidates.push(
    path.resolve(process.cwd(), 'node_modules/pdfjs-dist'),
    path.resolve(process.cwd(), 'server/node_modules/pdfjs-dist'),
    path.resolve(process.cwd(), '../node_modules/pdfjs-dist'),
  );
  return candidates.find((candidate) => fs.existsSync(path.join(candidate, 'cmaps')) && fs.existsSync(path.join(candidate, 'standard_fonts'))) || '';
}

const distDir = resolvePdfjsDistDir();

/** 从已取得的绘制指令中找出图片区域（视口坐标，原点在左上角、单位磅）。 */
export function findImageRegionsFromOperatorList(
  fnArray: number[],
  argsArray: unknown[],
  viewport: { width: number; height: number; transform: number[] },
): Rect[] {
  const pageRect: Rect = { x: 0, y: 0, width: viewport.width, height: viewport.height };
  const viewportMatrix = viewport.transform as Matrix;
  const stack: Matrix[] = [];
  const regions: Rect[] = [];
  let matrix: Matrix = IDENTITY_MATRIX;

  const addImage = (imageMatrix: Matrix) => {
    const region = intersectRect(unitSquareBounds(multiplyMatrix(viewportMatrix, imageMatrix)), pageRect);
    if (region) regions.push(region);
  };

  fnArray.forEach((fn, index) => {
    const args = argsArray[index] as unknown[] | undefined;
    switch (fn) {
      case OPS.save:
        stack.push(matrix);
        break;
      case OPS.restore:
        matrix = stack.pop() ?? matrix;
        break;
      case OPS.transform:
        matrix = multiplyMatrix(matrix, args as Matrix);
        break;
      case OPS.paintFormXObjectBegin:
        stack.push(matrix);
        if (Array.isArray(args?.[0])) matrix = multiplyMatrix(matrix, args[0] as Matrix);
        break;
      case OPS.paintFormXObjectEnd:
        matrix = stack.pop() ?? matrix;
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
        addImage(matrix);
        break;
      case OPS.paintImageXObjectRepeat: {
        // 同一张图片重复画在多个位置：args 为 [图片, 横向缩放, 纵向缩放, 位置数组(x, y 交替)]
        const [, scaleX, scaleY, positions] = args as [unknown, number, number, ArrayLike<number>];
        for (let i = 0; i + 1 < positions.length; i += 2) {
          addImage(multiplyMatrix(matrix, [scaleX, 0, 0, scaleY, positions[i], positions[i + 1]]));
        }
        break;
      }
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageMaskXObjectGroup:
        // 多张小图合并绘制，各自带变换矩阵
        for (const entry of (args?.[args.length - 1] ?? []) as Array<{ transform?: Matrix }>) {
          if (entry.transform) addImage(multiplyMatrix(matrix, entry.transform));
        }
        break;
      default:
        break;
    }
  });

  return mergeOverlappingRects(regions);
}

type PdfDocument = Awaited<ReturnType<typeof getDocument>['promise']>;
type PdfPage = Awaited<ReturnType<PdfDocument['getPage']>>;
type OutlineItem = NonNullable<Awaited<ReturnType<PdfDocument['getOutline']>>>[number];

async function readPageTexts(page: PdfPage): Promise<DualLayerPdfText[]> {
  const viewport = page.getViewport({ scale: 1 });
  // 视口坐标的 y 轴向下，再翻转一次回到 PDF 的 y 轴向上，同时已包含页面旋转和裁剪框偏移。
  const toOutputPage = multiplyMatrix([1, 0, 0, -1, 0, viewport.height], viewport.transform as Matrix);
  const content = await page.getTextContent();
  const texts: DualLayerPdfText[] = [];
  for (const item of content.items) {
    // 保留纯空格项：明确写出的空格带自身宽度，丢掉会让再次提取时的词间距消失。
    if (!('str' in item) || !item.str || !(item.width > 0)) continue;
    texts.push({
      text: item.str,
      matrix: multiplyMatrix(toOutputPage, item.transform as Matrix),
      advance: item.width,
    });
  }
  return texts;
}

async function readOutline(pdf: PdfDocument): Promise<DualLayerPdfOutlineNode[]> {
  const convert = async (items: OutlineItem[]): Promise<DualLayerPdfOutlineNode[]> => {
    const nodes: DualLayerPdfOutlineNode[] = [];
    for (const item of items) {
      const children = await convert(item.items || []);
      const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
      if (!Array.isArray(dest)) {
        // 没有跳转位置的书签无法保留，子书签上提一级。
        nodes.push(...children);
        continue;
      }

      const pageIndex = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
      const kind = (dest[1] as { name?: string } | undefined)?.name;
      const rawTop = kind === 'XYZ' ? dest[3] : kind === 'FitH' || kind === 'FitBH' ? dest[2] : null;
      let top: number | undefined;
      if (typeof rawTop === 'number') {
        const viewport = (await pdf.getPage(pageIndex + 1)).getViewport({ scale: 1 });
        top = viewport.height - viewport.convertToViewportPoint(0, rawTop)[1];
      }
      nodes.push({ title: item.title, pageIndex, top, children });
    }
    return nodes;
  };

  return convert((await pdf.getOutline()) || []);
}

export interface ProbeOptions {
  signal?: AbortSignal;
}

/**
 * 读取 PDF 的全部页面内容。pages 里的文字矩阵与图片区域可直接用于双层 PDF 输出；
 * 传入 onPage 时逐页读取（调用方可以边取边写，避免大文档把全部页面留在内存里）。
 */
export async function probePdf(bytes: Buffer, options: ProbeOptions & { onPage?: (page: PdfPageContent) => Promise<void> | void } = {}): Promise<PdfProbe> {
  if (!distDir) throw new Error('未安装 PDF 解析包 pdfjs-dist（请在 server 目录执行 pnpm install）');
  if (!bytes || bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('文件不是有效的 PDF（缺少 %PDF- 文件头）');
  }
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${distDir}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${distDir}/standard_fonts/`,
    wasmUrl: `${distDir}/wasm/`,
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const pdf = await loadingTask.promise;
  const pages: PdfPageContent[] = [];
  try {
    for (let index = 0; index < pdf.numPages; index += 1) {
      if (options.signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const page = await pdf.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1 });
      const texts = await readPageTexts(page);
      let imageRegions: Rect[] = [];
      try {
        const operatorList = await page.getOperatorList();
        imageRegions = findImageRegionsFromOperatorList(
          operatorList.fnArray as number[],
          operatorList.argsArray as unknown[],
          { width: viewport.width, height: viewport.height, transform: viewport.transform as number[] },
        );
      } catch {
        // 绘制指令解析失败时只跳过图片区域识别，正文文字仍然保留。
      }
      const content: PdfPageContent = {
        index,
        width: viewport.width,
        height: viewport.height,
        texts,
        imageRegions,
      };
      pages.push(content);
      await options.onPage?.(content);
      page.cleanup();
    }
    const outline = await readOutline(pdf);
    let title: string | undefined;
    try {
      const metadata = await pdf.getMetadata();
      const info = metadata?.info as { Title?: unknown } | undefined;
      if (typeof info?.Title === 'string' && info.Title.trim()) title = info.Title;
    } catch {
      /* 元数据缺失不影响正文 */
    }
    return { pageCount: pdf.numPages, pages, outline, title };
  } finally {
    await pdf.destroy();
  }
}

/** 仅读取页数与页面尺寸（不解析文字和绘制指令），用于文件校验。 */
export async function probePdfSummary(bytes: Buffer): Promise<{ pageCount: number; pages: Array<{ width: number; height: number }> }> {
  if (!distDir) throw new Error('未安装 PDF 解析包 pdfjs-dist（请在 server 目录执行 pnpm install）');
  if (!bytes || bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('文件不是有效的 PDF（缺少 %PDF- 文件头）');
  }
  const pdf = await getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${distDir}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${distDir}/standard_fonts/`,
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  }).promise;
  try {
    const pages: Array<{ width: number; height: number }> = [];
    for (let index = 0; index < pdf.numPages; index += 1) {
      const page = await pdf.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1 });
      pages.push({ width: viewport.width, height: viewport.height });
      page.cleanup();
    }
    return { pageCount: pdf.numPages, pages };
  } finally {
    await pdf.destroy();
  }
}
