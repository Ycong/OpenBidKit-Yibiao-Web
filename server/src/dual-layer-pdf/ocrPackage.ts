// 离线 OCR 依赖包（桌面依赖 ID：ocr-v1）的发现、校验与上传。
// 包格式与桌面 scripts/build-ocr-dependency.cjs 完全一致：manifest.json + onnxruntime-web 运行库
// + PaddleOCR PP-OCRv5 检测/识别模型 + 方向分类模型 + 字典 + 许可证。
// 模型不随仓库分发：运维可把解压后的目录通过 YIBIAO_OCR_DIR 挂载，或由管理员在前端上传 zip。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { getDataDir } from '../document/paths';
import type { DualLayerPdfEnvironment, OcrManifest } from './types';

interface ZipEntry {
  entryName: string;
  isDirectory: boolean;
  header?: { size?: number };
  getData(): Buffer;
}
interface AdmZipInstance {
  getEntries(): ZipEntry[];
}
type AdmZipConstructor = new (input?: Buffer | string) => AdmZipInstance;
const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip') as AdmZipConstructor;

export const OCR_DEPENDENCY_ID = 'ocr-v1';
export const SUPPORTED_MANIFEST_FORMAT = 1;
/** 上传包与解压后上限：桌面官方包约 23 MB / 37 MB，留足模型升级空间（上传受全局 multipart 100 MB 限制）。 */
export const MAX_OCR_PACKAGE_BYTES = 100 * 1024 * 1024;
export const MAX_OCR_EXTRACTED_BYTES = 400 * 1024 * 1024;
export const MAX_OCR_ARCHIVE_ENTRIES = 64;

export interface OcrPackageInfo {
  available: boolean;
  installed: boolean;
  version: string;
  dir: string;
  source: 'upload' | 'env' | '';
  message: string;
  manifest?: OcrManifest;
}

export interface OcrPackageLimits {
  packageBytes: number;
  extractedBytes: number;
}

export const OCR_PACKAGE_LIMITS: OcrPackageLimits = {
  packageBytes: MAX_OCR_PACKAGE_BYTES,
  extractedBytes: MAX_OCR_EXTRACTED_BYTES,
};

/** |relativePath| 必须落在 baseDir 内，禁止绝对路径、盘符与 `..` 逃逸。 */
export function resolveInside(baseDir: string, relativePath: string): string {
  const raw = String(relativePath || '').replace(/\\/g, '/').trim();
  if (!raw || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw) || raw.includes('\0')) {
    throw new Error(`依赖包路径不合法：${relativePath}`);
  }
  const base = path.resolve(baseDir);
  const target = path.resolve(base, raw);
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
    throw new Error(`依赖包路径越界：${relativePath}`);
  }
  return target;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`OCR 依赖包 manifest.json 缺少 ${label}`);
  return value.trim();
}

function requireTriple(value: unknown, label: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3 || value.some((item) => !Number.isFinite(Number(item)))) {
    throw new Error(`OCR 依赖包 manifest.json 的 ${label} 必须是三个数字`);
  }
  return [Number(value[0]), Number(value[1]), Number(value[2])];
}

/** 校验 manifest 结构，返回规范化后的清单。 */
export function normalizeOcrManifest(raw: unknown): OcrManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('OCR 依赖包 manifest.json 不是有效对象');
  const input = raw as Record<string, any>;
  if (Number(input.format) !== SUPPORTED_MANIFEST_FORMAT) {
    throw new Error(`文字识别组件与当前服务端不兼容（manifest.format=${String(input.format)}，需要 ${SUPPORTED_MANIFEST_FORMAT}）`);
  }
  const runtime = input.runtime && typeof input.runtime === 'object' ? input.runtime : {};
  const detection = input.detection && typeof input.detection === 'object' ? input.detection : {};
  const orientation = input.orientation && typeof input.orientation === 'object' ? input.orientation : {};
  const recognition = input.recognition && typeof input.recognition === 'object' ? input.recognition : {};
  return {
    format: SUPPORTED_MANIFEST_FORMAT,
    version: typeof input.version === 'string' ? input.version : undefined,
    runtime: {
      script: requireString(runtime.script, 'runtime.script'),
      wasm: requireString(runtime.wasm, 'runtime.wasm'),
    },
    detection: {
      model: requireString(detection.model, 'detection.model'),
      mean: requireTriple(detection.mean, 'detection.mean'),
      std: requireTriple(detection.std, 'detection.std'),
      thresh: Number(detection.thresh),
      boxThresh: Number(detection.boxThresh),
      unclipRatio: Number(detection.unclipRatio),
      maxSideLength: Number(detection.maxSideLength),
    },
    orientation: {
      model: requireString(orientation.model, 'orientation.model'),
      width: Number(orientation.width),
      height: Number(orientation.height),
      mean: requireTriple(orientation.mean, 'orientation.mean'),
      std: requireTriple(orientation.std, 'orientation.std'),
    },
    recognition: {
      model: requireString(recognition.model, 'recognition.model'),
      height: Number(recognition.height),
      dictionary: requireString(recognition.dictionary, 'recognition.dictionary'),
    },
    models: input.models && typeof input.models === 'object'
      ? {
          detection: typeof input.models.detection === 'string' ? input.models.detection : undefined,
          recognition: typeof input.models.recognition === 'string' ? input.models.recognition : undefined,
          orientation: typeof input.models.orientation === 'string' ? input.models.orientation : undefined,
        }
      : undefined,
  };
}

/** 校验目录内是否存在 manifest 引用的全部文件，返回清单；缺失时返回可读错误。 */
export function validateOcrPackageDir(dir: string): OcrPackageInfo {
  const base: OcrPackageInfo = { available: false, installed: false, version: '', dir, source: '', message: '' };
  if (!dir) return { ...base, message: '未配置文字识别组件目录' };
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
    return { ...base, message: '未安装文字识别组件（缺少 manifest.json）' };
  }
  let manifest: OcrManifest;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf-8')) as unknown;
    manifest = normalizeOcrManifest(raw);
  } catch (error) {
    return { ...base, message: error instanceof Error ? error.message : String(error) };
  }
  const triples: Array<{ mean: number[]; std: number[] }> = [manifest.detection, manifest.orientation];
  if (!triples.every((part) => [...part.mean, ...part.std].every((value: number) => Number.isFinite(value)))) {
    return { ...base, installed: true, version: manifest.version || '', manifest, message: 'OCR 依赖包 manifest.json 的数值参数无效' };
  }
  const required = [
    manifest.runtime.script,
    manifest.runtime.wasm,
    manifest.detection.model,
    manifest.orientation.model,
    manifest.recognition.model,
    manifest.recognition.dictionary,
  ];
  for (const relativePath of required) {
    let target = '';
    try {
      target = resolveInside(dir, relativePath);
    } catch (error) {
      return { ...base, installed: true, version: manifest.version || '', manifest, message: error instanceof Error ? error.message : String(error) };
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      return { ...base, installed: true, version: manifest.version || '', manifest, message: `文字识别组件缺少文件：${relativePath}` };
    }
  }
  return {
    available: true,
    installed: true,
    version: manifest.version || '',
    dir,
    source: '',
    message: '',
    manifest,
  };
}

export function getOcrUploadDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.YIBIAO_OCR_UPLOAD_DIR || '').trim();
  return configured || path.join(getDataDir(), 'ocr-models', OCR_DEPENDENCY_ID);
}

export function getOcrEnvDir(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.YIBIAO_OCR_DIR || '').trim();
}

/**
 * 当前可用的 OCR 组件：优先使用上传目录，其次 YIBIAO_OCR_DIR。
 * 上传目录存在但损坏时不静默回退到 env（避免用户误以为用了新包），而是在 message 里说明。
 */
export function resolveOcrPackage(env: NodeJS.ProcessEnv = process.env): OcrPackageInfo {
  const uploadDir = getOcrUploadDir(env);
  if (fs.existsSync(path.join(uploadDir, 'manifest.json'))) {
    const info = validateOcrPackageDir(uploadDir);
    return { ...info, source: 'upload' };
  }
  const envDir = getOcrEnvDir(env);
  if (envDir) {
    const info = validateOcrPackageDir(envDir);
    return { ...info, source: 'env' };
  }
  return {
    available: false,
    installed: false,
    version: '',
    dir: '',
    source: '',
    message: '未安装文字识别组件：请上传 ocr-v1 依赖包，或通过 YIBIAO_OCR_DIR 指定模型目录；未安装时仍可生成保留正文文字层的双层 PDF。',
  };
}

export function describeOcrEnvironment(env: NodeJS.ProcessEnv = process.env): DualLayerPdfEnvironment['ocr'] {
  const info = resolveOcrPackage(env);
  return {
    available: info.available,
    installed: info.installed,
    version: info.version,
    dir: info.dir,
    source: info.source,
    message: info.message,
    models: info.manifest?.models,
    limits: OCR_PACKAGE_LIMITS,
    canUpload: true,
  };
}

const ALLOWED_FLAT_FILES = new Set(['manifest.json', 'dict.txt', 'det.onnx', 'rec.onnx', 'cls.onnx']);

function isAllowedArchivePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.startsWith('ort/') || normalized.startsWith('licenses/')) return true;
  return ALLOWED_FLAT_FILES.has(normalized);
}

export interface ExtractOcrOptions {
  /** 解压目标目录；缺省为上传目录。测试可指定。 */
  targetDir?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * 校验并解压 ocr-v1 zip。先解到同磁盘临时目录，全部校验通过后再替换正式目录；
 * 任何失败都不会破坏已有可用模型。
 */
export async function installOcrPackage(zipBytes: Buffer, options: ExtractOcrOptions = {}): Promise<OcrPackageInfo> {
  if (!Buffer.isBuffer(zipBytes) || zipBytes.length < 22) throw new Error('未收到有效的 OCR 依赖包 zip');
  if (zipBytes.length > MAX_OCR_PACKAGE_BYTES) {
    throw new Error(`OCR 依赖包过大（${(zipBytes.length / 1024 / 1024).toFixed(1)} MB），上限 ${MAX_OCR_PACKAGE_BYTES / 1024 / 1024} MB`);
  }
  if (!(zipBytes[0] === 0x50 && zipBytes[1] === 0x4b)) throw new Error('OCR 依赖包不是有效的 zip 文件');

  let zip: AdmZipInstance;
  try {
    zip = new AdmZip(zipBytes);
  } catch (error) {
    throw new Error(`OCR 依赖包无法解压：${error instanceof Error ? error.message : String(error)}`);
  }
  const entries = zip.getEntries();
  if (!entries.length) throw new Error('OCR 依赖包是空的');
  if (entries.length > MAX_OCR_ARCHIVE_ENTRIES) throw new Error(`OCR 依赖包文件数过多（${entries.length}），上限 ${MAX_OCR_ARCHIVE_ENTRIES}`);

  let totalBytes = 0;
  const cleanEntries: Array<{ entry: ZipEntry; name: string }> = [];
  for (const entry of entries) {
    const rawName = String(entry.entryName || '');
    if (entry.isDirectory) continue;
    if (rawName.includes('\0')) throw new Error('OCR 依赖包包含非法文件名');
    // resolveInside 同时拒绝绝对路径、盘符和 `..` 逃逸。
    resolveInside(os.tmpdir(), rawName);
    const name = rawName.replace(/\\/g, '/');
    if (!isAllowedArchivePath(name)) throw new Error(`OCR 依赖包包含未预期的文件：${name}（只允许 manifest.json、dict.txt、模型 .onnx、ort/、licenses/）`);
    const size = Number(entry.header?.size || 0);
    if (!Number.isFinite(size) || size < 0) throw new Error(`OCR 依赖包文件大小无效：${name}`);
    totalBytes += size;
    if (totalBytes > MAX_OCR_EXTRACTED_BYTES) {
      throw new Error(`OCR 依赖包解压后过大，上限 ${MAX_OCR_EXTRACTED_BYTES / 1024 / 1024} MB`);
    }
    cleanEntries.push({ entry, name });
  }
  if (!cleanEntries.some((item) => item.name === 'manifest.json')) throw new Error('OCR 依赖包缺少 manifest.json');

  const targetDir = options.targetDir || getOcrUploadDir(options.env);
  const parentDir = path.dirname(targetDir);
  await fs.promises.mkdir(parentDir, { recursive: true });
  const stagingDir = await fs.promises.mkdtemp(path.join(parentDir, '.ocr-install-'));
  try {
    let extractedBytes = 0;
    for (const { entry, name } of cleanEntries) {
      const target = resolveInside(stagingDir, name);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const data = entry.getData();
      extractedBytes += data.length;
      if (extractedBytes > MAX_OCR_EXTRACTED_BYTES) {
        throw new Error(`OCR 依赖包解压后过大，上限 ${MAX_OCR_EXTRACTED_BYTES / 1024 / 1024} MB`);
      }
      await fs.promises.writeFile(target, data);
    }
    const validated = validateOcrPackageDir(stagingDir);
    if (!validated.available) throw new Error(validated.message || 'OCR 依赖包校验失败');

    const backupDir = `${targetDir}.old-${Date.now()}`;
    let movedOld = false;
    if (fs.existsSync(targetDir)) {
      await fs.promises.rename(targetDir, backupDir);
      movedOld = true;
    }
    try {
      await fs.promises.rename(stagingDir, targetDir);
    } catch (error) {
      if (movedOld) await fs.promises.rename(backupDir, targetDir).catch(() => undefined);
      throw error;
    }
    if (movedOld) await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
    return { ...validated, dir: targetDir, source: 'upload' };
  } finally {
    await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
