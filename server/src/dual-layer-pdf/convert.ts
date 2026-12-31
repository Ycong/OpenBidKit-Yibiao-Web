// 双层 PDF 转换流水线：
//   源文件（PDF，或 LibreOffice 转出的 PDF）→ pdfjs 读取文字/图片区域/书签 → mutool 渲染页面图片
//   → 含图片页面可选离线 OCR → 写入「整页图片 + 不可见文字层 + 书签」的新 PDF。
// 与桌面 dualLayerPdfService/workerMain 流程一致；OCR 依赖缺失或失败时降级为保留正文文字层。
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { createDualLayerPdfWriter, type DualLayerPdfWriter } from './pdfWriter';
import { probePdf } from './pdfInspect';
import {
  convertOfficeToPdf,
  isAbortError,
  MAX_PDF_PAGES,
  OCR_DPI,
  RENDER_DPI,
  renderPdfPages,
} from './render';
import { createOcrRunner, type OcrRunner } from './ocrRuntime';
import { resolveOcrPackage } from './ocrPackage';
import type { OcrPackageInfo } from './ocrPackage';
import type { DualLayerPdfText, PdfPageContent } from './types';

export const WORD_EXTENSIONS = ['.docx', '.doc', '.wps'];
export const PDF_EXTENSIONS = ['.pdf'];
export const SOURCE_EXTENSIONS = [...PDF_EXTENSIONS, ...WORD_EXTENSIONS];

export interface ConvertDeps {
  probePdf: typeof probePdf;
  renderPdfPages: typeof renderPdfPages;
  convertOfficeToPdf: typeof convertOfficeToPdf;
  createOcrRunner: typeof createOcrRunner;
  resolveOcrPackage: typeof resolveOcrPackage;
  createDualLayerPdfWriter: typeof createDualLayerPdfWriter;
}

export const defaultConvertDeps: ConvertDeps = {
  probePdf,
  renderPdfPages,
  convertOfficeToPdf,
  createOcrRunner,
  resolveOcrPackage,
  createDualLayerPdfWriter,
};

export interface ConvertProgress {
  status?: 'converting' | 'rendering' | 'ocr';
  pageCount?: number;
  pageDone?: number;
  backendLabel?: string;
}

export interface ConvertToDualLayerInput {
  sourcePath: string;
  outputPath: string;
  workDir: string;
  title: string;
  /** 是否对含图片/扫描页运行离线 OCR（默认 true）；关闭后只保留原 PDF 正文文字层。 */
  ocrEnabled?: boolean;
  /** 是否生成双层 PDF（默认 true）。关闭后可仅输出逐页图片 ZIP。 */
  outputPdfEnabled?: boolean;
  /** 逐页图片 ZIP 输出路径（可选）：把渲染出的 150dpi JPG 按页序打包进同一 ZIP。 */
  pageImagesZipPath?: string;
  signal?: AbortSignal;
  onProgress?: (progress: ConvertProgress) => Promise<void> | void;
  deps?: Partial<ConvertDeps>;
}

export interface ConvertResult {
  pageCount: number;
  outlineCount: number;
  backendLabel: string;
  ocrImagePages: number;
  ocrFailedPages: number;
  /** 是否实际使用了 OCR 识别出文字。 */
  ocrUsed: boolean;
  warnings: string[];
}

function abortError(): Error {
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/** ZIP 内文件名前缀：去掉 Windows/Unix 路径分隔符与保留字符，避免生成危险条目名。 */
function pageImageBaseName(input: string): string {
  return String(input || '页面').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim() || '页面';
}

/** 读取 JPEG 的像素尺寸（SOF 标记，兼容 SOF0-SOF15 中除 DHT/JPG/DAC 外的段）。 */
export function readJpegSize(bytes: Buffer): { width: number; height: number } | null {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) return null;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}

function describeOcrUnavailable(message: string, imagePageCount: number): string {
  return `文字识别不可用：${message || '未安装文字识别组件'}。已生成保留正文文字层的双层 PDF，${imagePageCount} 页含图片的文字无法搜索和复制。`;
}

/**
 * 把一份源文件转换为双层 PDF。返回页数、书签数、OCR 统计与告警；失败或取消时抛出异常，
 * 已写出的临时文件会被清理，不会留下半成品。
 */
export async function convertToDualLayerPdf(input: ConvertToDualLayerInput): Promise<ConvertResult> {
  const deps: ConvertDeps = { ...defaultConvertDeps, ...input.deps };
  const warnings: string[] = [];
  const signal = input.signal;
  const ext = path.extname(input.sourcePath).toLowerCase();
  let writer: DualLayerPdfWriter | null = null;
  let ocrRunner: OcrRunner | null = null;
  const outputPdfEnabled = input.outputPdfEnabled !== false;
  if (!outputPdfEnabled && !input.pageImagesZipPath) {
    throw new Error('请至少选择生成双层 PDF 或逐页图片 ZIP');
  }

  try {
    throwIfAborted(signal);
    let pdfPath = input.sourcePath;
    let backendLabel = '';
    await input.onProgress?.({ status: 'converting' });
    if (ext !== '.pdf') {
      if (!WORD_EXTENSIONS.includes(ext)) throw new Error(`不支持的文件类型：${ext || '未知'}（支持 PDF、DOCX、DOC、WPS）`);
      const office = await deps.convertOfficeToPdf(input.sourcePath, input.workDir, { signal });
      pdfPath = office.pdfPath;
      backendLabel = office.label;
      await input.onProgress?.({ status: 'converting', backendLabel });
    }
    throwIfAborted(signal);

    const bytes = await fs.promises.readFile(pdfPath);
    const probe = await deps.probePdf(bytes, { signal });
    if (!probe.pageCount) throw new Error('PDF 没有任何页面');
    if (probe.pageCount > MAX_PDF_PAGES) throw new Error(`PDF 页数过多（${probe.pageCount} 页），上限 ${MAX_PDF_PAGES} 页`);

    await input.onProgress?.({ status: 'rendering', pageCount: probe.pageCount, pageDone: 0 });
    const renderDir = path.join(input.workDir, `pages-${RENDER_DPI}`);
    const renderedPages = await deps.renderPdfPages({
      pdfPath,
      outputDir: renderDir,
      dpi: RENDER_DPI,
      signal,
    });
    if (renderedPages.length !== probe.pageCount) {
      throw new Error(`PDF 渲染页数不一致：应为 ${probe.pageCount} 页，实际 ${renderedPages.length} 页`);
    }

    // ---- 可选离线 OCR ----
    const ocrByPage = new Map<number, DualLayerPdfText[]>();
    let ocrImagePages = 0;
    let ocrFailedPages = 0;
    let ocrUsed = false;
    const imagePages = probe.pages.filter((page) => page.imageRegions.length > 0);
    let ocrInfo: OcrPackageInfo;
    try {
      ocrInfo = deps.resolveOcrPackage();
    } catch (error) {
      ocrInfo = { available: false, installed: false, version: '', dir: '', source: '', message: error instanceof Error ? error.message : String(error) };
    }
    if (!outputPdfEnabled) {
      // 逐页 ZIP 只包含渲染图，不需要识别或叠加文字层。
    } else if (imagePages.length && input.ocrEnabled === false) {
      warnings.push('已关闭离线 OCR：含图片或扫描页中的文字不会进入文字层，正文文字层不受影响');
    } else if (imagePages.length && !ocrInfo.available) {
      warnings.push(describeOcrUnavailable(ocrInfo.message, imagePages.length));
    } else if (imagePages.length) {
      try {
        await input.onProgress?.({ status: 'ocr', pageCount: probe.pageCount, pageDone: 0 });
        ocrRunner = await deps.createOcrRunner();
        const ocrRenderDir = path.join(input.workDir, `pages-${OCR_DPI}`);
        const ocrPages = await deps.renderPdfPages({
          pdfPath,
          outputDir: ocrRenderDir,
          dpi: OCR_DPI,
          signal,
        });
        if (ocrPages.length !== probe.pageCount) {
          throw new Error(`OCR 渲染页数不一致：应为 ${probe.pageCount} 页，实际 ${ocrPages.length} 页`);
        }
        for (const [imageIndex, page] of imagePages.entries()) {
          throwIfAborted(signal);
          try {
            const image = await fs.promises.readFile(ocrPages[page.index]);
            const texts = await ocrRunner.recognizePage({
              image,
              pageHeight: page.height,
              regions: page.imageRegions,
              nativeTexts: page.texts,
              scale: OCR_DPI / 72,
              signal,
            });
            if (texts.length) {
              ocrUsed = true;
              ocrByPage.set(page.index, texts);
            }
          } catch (error) {
            if (isAbortError(error) || signal?.aborted) throw error;
            ocrFailedPages += 1;
          }
          await input.onProgress?.({ status: 'ocr', pageDone: imageIndex + 1 });
        }
        ocrImagePages = imagePages.length;
        await ocrRunner.close();
        ocrRunner = null;
        if (ocrFailedPages > 0) {
          warnings.push(`有 ${ocrFailedPages} 页的图片文字识别失败，这些图片中的文字无法搜索和复制`);
        }
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) throw error;
        await ocrRunner?.close().catch(() => undefined);
        ocrRunner = null;
        if (ocrFailedPages === 0) {
          warnings.push(describeOcrUnavailable(error instanceof Error ? error.message : String(error), imagePages.length));
        } else {
          warnings.push(`有 ${ocrImagePages + (imagePages.length - ocrImagePages)} 页含图片，仅部分完成文字识别（${error instanceof Error ? error.message : String(error)}）`);
        }
      }
    }

    // ---- 按需写入双层 PDF ----
    if (outputPdfEnabled) {
      writer = await deps.createDualLayerPdfWriter(input.outputPath);
      for (const page of probe.pages) {
        throwIfAborted(signal);
        const image = await fs.promises.readFile(renderedPages[page.index]);
        const size = readJpegSize(image) || {
          width: Math.round(page.width * RENDER_DPI / 72),
          height: Math.round(page.height * RENDER_DPI / 72),
        };
        const texts = [...page.texts, ...(ocrByPage.get(page.index) || [])];
        await writer.addPage({
          width: page.width,
          height: page.height,
          jpeg: image,
          imageWidth: size.width,
          imageHeight: size.height,
          texts,
        });
        await input.onProgress?.({ status: 'rendering', pageCount: probe.pageCount, pageDone: page.index + 1 });
      }
      await writer.finish({ outline: probe.outline, title: input.title });
      writer = null;
    }

    // ---- 可选逐页图片 ZIP（每页一张 JPG，按页码补零排序） ----
    if (input.pageImagesZipPath) {
      throwIfAborted(signal);
      const zip = new AdmZip();
      const baseName = pageImageBaseName(input.title);
      const digits = Math.max(3, String(probe.pageCount).length);
      for (const page of probe.pages) {
        throwIfAborted(signal);
        const image = await fs.promises.readFile(renderedPages[page.index]);
        const pageNumber = String(page.index + 1).padStart(digits, '0');
        zip.addFile(`${baseName}_${pageNumber}.jpg`, image);
      }
      await fs.promises.mkdir(path.dirname(input.pageImagesZipPath), { recursive: true });
      await fs.promises.writeFile(input.pageImagesZipPath, zip.toBuffer());
      await input.onProgress?.({ status: 'rendering', pageCount: probe.pageCount, pageDone: probe.pageCount });
    }

    if (outputPdfEnabled && !probe.outline.length) warnings.push('文档没有可用的标题书签，未生成书签');
    const hasAnyText = probe.pages.some((page: PdfPageContent) => page.texts.length > 0) || ocrByPage.size > 0;
    if (outputPdfEnabled && !hasAnyText) warnings.push('本 PDF 没有可提取的正文文字，且未识别到图片文字，生成的文件只包含页面图片');

    return {
      pageCount: probe.pageCount,
      outlineCount: probe.outline.length,
      backendLabel,
      ocrImagePages,
      ocrFailedPages,
      ocrUsed,
      warnings,
    };
  } catch (error) {
    await writer?.abort().catch(() => undefined);
    await (ocrRunner as OcrRunner | null)?.close().catch(() => undefined);
    if (input.pageImagesZipPath) await fs.promises.rm(input.pageImagesZipPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
