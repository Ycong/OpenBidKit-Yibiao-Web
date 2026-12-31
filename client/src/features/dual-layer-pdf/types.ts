/** 双层 PDF / 离线 OCR 客户端类型（与 server/src/dual-layer-pdf/types.ts 对应）。 */
export type DualLayerPdfItemStatus = 'pending' | 'converting' | 'rendering' | 'ocr' | 'done' | 'error' | 'canceled';

export interface DualLayerPdfItem {
  id: string;
  fileName: string;
  sourcePath: string;
  ext: string;
  size: number;
  status: DualLayerPdfItemStatus;
  pageCount: number;
  pageDone: number;
  backendLabel: string;
  outputPath: string;
  outputName: string;
  imageZipPath: string;
  imageZipName: string;
  message: string;
  warnings: string[];
  ocrImagePages: number;
  ocrFailedPages: number;
  createdAt: string;
  updatedAt: string;
}

export interface DualLayerPdfTaskState {
  taskId: string;
  status: 'running' | 'success' | 'error' | 'canceled';
  progress: number;
  message: string;
  logs: string[];
  startedAt: string;
  updatedAt: string;
  error?: string;
}

export interface DualLayerPdfState {
  running: boolean;
  canceling: boolean;
  ocrEnabled: boolean;
  pdfEnabled: boolean;
  imageZipEnabled: boolean;
  task: DualLayerPdfTaskState | null;
  items: DualLayerPdfItem[];
}

export interface DualLayerPdfEnvironment {
  mutool: { available: boolean; path: string };
  chromium: { available: boolean; path: string };
  libreoffice: { available: boolean; path: string; label: string };
  ocr: {
    available: boolean;
    installed: boolean;
    version: string;
    dir: string;
    source: 'upload' | 'env' | '';
    message: string;
    models?: { detection?: string; recognition?: string; orientation?: string };
    limits: { packageBytes: number; extractedBytes: number };
    canUpload: boolean;
  };
}

export interface DualLayerPdfUploadResult {
  items: DualLayerPdfItem[];
  errors: string[];
}
