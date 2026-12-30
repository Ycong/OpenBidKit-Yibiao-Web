// multipart 上传的两条共享收集路径：
//   - collectParsedImports：每 part 落临时文件 → parseDocument（technical_plan / rejection_check 导入用）。
//   - collectRawUploads   ：仅收字节缓冲，不解析（duplicate_check 选文件 / knowledge_base copy_source 用，
//     调用方自行决定落盘与是否再解析）。单 part 失败不阻断整批（收集到 errors）。
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import type { FastifyRequest } from 'fastify';
import { parseDocument, isLibreOfficeMissingError, type ParsedImport } from './parser';
import { convertPdfToDocx, isMutoolAvailable } from './pdfToDocx';

export interface CollectedImports {
  docs: ParsedImport[];
  errors: string[];
  officeMissing: boolean;
}

/**
 * 上传的 Word 原件字节保留给商务模板提取（对齐桌面 persistTenderSourceDocx）：
 * 之前只有文字版 PDF 预转的 Word 会落盘，直接上传的 .docx 没有 sourceDocxBytes，
 * 导致多份 Word 原件无法进入 list-blocks / extract-chapters。
 */
export function attachUploadedOriginalBytes<T extends ParsedImport>(doc: T, ext: string, buffer: Buffer): T {
  if (String(ext || '').toLowerCase() === '.docx') doc.sourceDocxBytes = buffer;
  return doc;
}

export async function collectParsedImports(req: FastifyRequest): Promise<CollectedImports> {
  const docs: ParsedImport[] = [];
  const errors: string[] = [];
  let officeMissing = false;
  for await (const part of req.files()) {
    const fileName = String(part.filename || 'upload');
    const ext = path.extname(fileName).toLowerCase();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-upload-'));
    const tmpPath = path.join(tmpDir, `upload${ext || ''}`);
    try {
      const buffer = await part.toBuffer();
      await fs.writeFile(tmpPath, buffer);
      let pdfHasTextLayer: boolean | undefined;
      const result = await parseDocument(
        tmpPath,
        ext === '.pdf' ? { onPdfTextLayer: (present) => { pdfHasTextLayer = present; } } : {},
      );
      const doc: ParsedImport = { fileName, ...result };
      attachUploadedOriginalBytes(doc, ext, buffer);
      doc.originalBytes = buffer;
      if (ext === '.pdf' && pdfHasTextLayer !== undefined) {
        doc.pdfHasTextLayer = pdfHasTextLayer;
        // 文字版 PDF 预转 Word 原件（商务模板提取/抽章依赖 docx 原文结构）。
        if (pdfHasTextLayer && isMutoolAvailable()) {
          try {
            const docxPath = path.join(tmpDir, 'converted.docx');
            await convertPdfToDocx(tmpPath, docxPath);
            doc.sourceDocxBytes = await fs.readFile(docxPath);
          } catch (convertError) {
            doc.sourceDocxError = convertError instanceof Error ? convertError.message : String(convertError);
          }
        }
      }
      docs.push(doc);
    } catch (error) {
      if (isLibreOfficeMissingError(error)) officeMissing = true;
      errors.push(`${fileName}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return { docs, errors, officeMissing };
}

export interface RawUpload {
  fileName: string;
  ext: string;
  buffer: Buffer;
}

export interface CollectedRawUploads {
  files: RawUpload[];
  errors: string[];
}

// 仅收集 multipart 字节缓冲（不落临时文件、不解析）。调用方自行持久化或再 parseDocument。
export async function collectRawUploads(req: FastifyRequest): Promise<CollectedRawUploads> {
  const files: RawUpload[] = [];
  const errors: string[] = [];
  for await (const part of req.files()) {
    const fileName = String(part.filename || 'upload');
    const ext = path.extname(fileName).toLowerCase();
    try {
      const buffer = await part.toBuffer();
      files.push({ fileName, ext, buffer });
    } catch (error) {
      errors.push(`${fileName}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { files, errors };
}
