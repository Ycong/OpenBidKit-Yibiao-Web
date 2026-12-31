/** 文字识别组件包（ocr-v1）的清单，由桌面 scripts/build-ocr-dependency.cjs 生成。 */
export interface OcrManifest {
  format: number;
  version?: string;
  runtime: { script: string; wasm: string };
  detection: {
    model: string;
    mean: [number, number, number];
    std: [number, number, number];
    thresh: number;
    boxThresh: number;
    unclipRatio: number;
    maxSideLength: number;
  };
  orientation: { model: string; width: number; height: number; mean: [number, number, number]; std: [number, number, number] };
  recognition: { model: string; height: number; dictionary: string };
  models?: { detection?: string; recognition?: string; orientation?: string };
}

/** 一段不可见文字：matrix 把 1 个单位的字高映射到页面坐标（磅，原点在左下角），advance 是沿书写方向的宽度。 */
export interface DualLayerPdfText {
  text: string;
  matrix: [number, number, number, number, number, number];
  advance: number;
}

/** 书签节点 [{ title, pageIndex, top, children }]：top 是目标位置距页面底边的高度，缺省时跳到页首。 */
export interface DualLayerPdfOutlineNode {
  title: string;
  pageIndex: number;
  top?: number;
  children: DualLayerPdfOutlineNode[];
}

/** 从 PDF 读出的单页内容（坐标均为输出页面坐标：磅、原点在左下角）。 */
export interface PdfPageContent {
  index: number;
  width: number;
  height: number;
  texts: DualLayerPdfText[];
  /** 图片区域，视口坐标（原点在左上角、单位磅）。 */
  imageRegions: Array<{ x: number; y: number; width: number; height: number }>;
}

export interface PdfProbe {
  pageCount: number;
  pages: PdfPageContent[];
  outline: DualLayerPdfOutlineNode[];
  /** Info 字典里的标题（有则返回）。 */
  title?: string;
}

export type DualLayerPdfItemStatus = 'pending' | 'converting' | 'rendering' | 'ocr' | 'done' | 'error' | 'canceled';

export interface DualLayerPdfItem {
  id: string;
  fileName: string;
  /** 源文件相对项目工作区的路径（dual-layer-pdf/sources/...）。 */
  sourcePath: string;
  ext: string;
  size: number;
  status: DualLayerPdfItemStatus;
  pageCount: number;
  pageDone: number;
  /** 使用的 Word→PDF 转换程序（如 LibreOffice），PDF 输入为空。 */
  backendLabel: string;
  /** 输出 PDF 相对工作区的路径；未生成时为空。 */
  outputPath: string;
  /** 完成时的下载文件名。 */
  outputName: string;
  /** 逐页图片 ZIP 相对工作区的路径；未启用或未生成时为空。 */
  imageZipPath: string;
  /** 逐页图片 ZIP 下载文件名。 */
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
  /** 是否输出双层 PDF。 */
  pdfEnabled: boolean;
  /** 是否输出逐页图片 ZIP（每页一张 150dpi JPG）。 */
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
