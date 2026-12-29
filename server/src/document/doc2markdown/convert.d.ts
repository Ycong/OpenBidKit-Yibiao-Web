// Type shim for the verbatim-ported convert.mjs (ESM, no own .d.ts).
// Runtime contract verified against client/electron/services/doc2markdown/convert.mjs.
export class ConversionError extends Error {
  code: string;
  details?: Record<string, unknown>;
}
export interface ConvertImage {
  buffer: Buffer;
  mime: string;
  sourceName: string;
}
export interface ConvertOptions {
  includeImages?: boolean;
  imageResolver?: ((image: ConvertImage) => Promise<string>) | null;
  /** PDF 解析时回调前几页是否存在有效文字层（扫描件为 false）。 */
  onPdfTextLayer?: (hasTextLayer: boolean) => void;
}
export function convertPathToMarkdown(inputPath: string, options?: ConvertOptions): Promise<string>;
export function detectFileFormat(inputPath: string): Promise<string>;
export function convertTenderPdfToDocx(command: string, inputPath: string, outputPath: string): Promise<void>;
