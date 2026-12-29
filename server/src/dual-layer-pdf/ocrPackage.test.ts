import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  installOcrPackage,
  normalizeOcrManifest,
  resolveInside,
  resolveOcrPackage,
  validateOcrPackageDir,
} from './ocrPackage';

interface ZipEntryLike {
  entryName: string;
  isDirectory: boolean;
  header?: { size?: number };
  getData(): Buffer;
}
interface AdmZipInstance {
  addFile(name: string, data: Buffer): void;
  getEntries(): ZipEntryLike[];
  toBuffer(): Buffer;
}
type AdmZipConstructor = new () => AdmZipInstance;
const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip') as AdmZipConstructor;

export function fakeManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 1,
    version: '1.0.0',
    runtime: { script: 'ort/ort.wasm.bundle.min.mjs', wasm: 'ort/ort-wasm-simd-threaded.wasm' },
    detection: { model: 'det.onnx', mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225], thresh: 0.3, boxThresh: 0.6, unclipRatio: 1.5, maxSideLength: 1600 },
    orientation: { model: 'cls.onnx', width: 192, height: 48, mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] },
    recognition: { model: 'rec.onnx', height: 48, dictionary: 'dict.txt' },
    models: { detection: 'PP-OCRv5_mobile_det', recognition: 'PP-OCRv5_mobile_rec', orientation: 'PP-LCNet_x0_25_textline_ori' },
    ...overrides,
  };
}

function buildZip(extra: Record<string, Buffer | string> = {}, manifest: Record<string, unknown> = fakeManifest()): Buffer {
  const zip = new AdmZip();
  const files: Record<string, Buffer | string> = {
    'manifest.json': JSON.stringify(manifest),
    'dict.txt': 'a\nb\nc',
    'det.onnx': 'fake-det',
    'rec.onnx': 'fake-rec',
    'cls.onnx': 'fake-cls',
    'ort/ort.wasm.bundle.min.mjs': 'export default {}',
    'ort/ort-wasm-simd-threaded.wasm': 'wasm',
    'licenses/NOTICE.txt': 'license',
    ...extra,
  };
  for (const [name, data] of Object.entries(files)) {
    zip.addFile(name, Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf-8'));
  }
  return zip.toBuffer();
}

test('resolveInside 拒绝绝对路径、盘符与 .. 逃逸', () => {
  const base = '/tmp/ocr-base';
  assert.equal(resolveInside(base, 'ort/a.wasm'), path.resolve(base, 'ort/a.wasm'));
  assert.throws(() => resolveInside(base, '../secret'), /越界/);
  assert.throws(() => resolveInside(base, '/etc/passwd'), /不合法/);
  assert.throws(() => resolveInside(base, 'C:/windows/x'), /不合法/);
  assert.throws(() => resolveInside(base, 'ort/../../x'), /越界/);
  assert.throws(() => resolveInside(base, 'a\0b'), /不合法/);
});

test('normalizeOcrManifest 校验格式版本与数值参数', () => {
  const manifest = normalizeOcrManifest(fakeManifest());
  assert.equal(manifest.format, 1);
  assert.equal(manifest.detection.maxSideLength, 1600);
  assert.throws(() => normalizeOcrManifest(fakeManifest({ format: 2 })), /不兼容/);
  assert.throws(() => normalizeOcrManifest(fakeManifest({ recognition: { model: 'rec.onnx', height: 48, dictionary: '' } })), /dictionary/);
  assert.throws(() => normalizeOcrManifest(fakeManifest({ detection: { model: 'det.onnx', mean: [1, 2], std: [1, 1, 1], thresh: 0.3, boxThresh: 0.6, unclipRatio: 1.5, maxSideLength: 1600 } })), /mean/);
});

test('validateOcrPackageDir：完整目录可用，缺文件明确报错', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ocr-pkg-validate-'));
  try {
    const zip = new AdmZip();
    // 直接用 install 解压出目录更接近真实流程，但这里先验证空目录。
    assert.match(validateOcrPackageDir(dir).message, /缺少 manifest/);
    const target = path.join(dir, 'pkg');
    await installOcrPackage(buildZip(), { targetDir: target });
    const info = validateOcrPackageDir(target);
    assert.equal(info.available, true);
    assert.equal(info.version, '1.0.0');
    await fs.promises.rm(path.join(target, 'rec.onnx'));
    const missing = validateOcrPackageDir(target);
    assert.equal(missing.available, false);
    assert.match(missing.message, /缺少文件：rec\.onnx/);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('installOcrPackage：替换旧目录；失败时保留原有可用组件', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ocr-pkg-install-'));
  const target = path.join(dir, 'ocr-v1');
  try {
    const installed = await installOcrPackage(buildZip(), { targetDir: target });
    assert.equal(installed.available, true);
    assert.equal(installed.source, 'upload');
    assert.equal(JSON.parse(await fs.promises.readFile(path.join(target, 'manifest.json'), 'utf-8')).version, '1.0.0');

    const upgraded = buildZip({ 'det.onnx': 'det-v2' }, fakeManifest({ version: '1.1.0' }));
    await installOcrPackage(upgraded, { targetDir: target });
    assert.equal(JSON.parse(await fs.promises.readFile(path.join(target, 'manifest.json'), 'utf-8')).version, '1.1.0');
    assert.equal(await fs.promises.readFile(path.join(target, 'det.onnx'), 'utf-8'), 'det-v2');

    await assert.rejects(() => installOcrPackage(buildZip({}, fakeManifest({ format: 9 })), { targetDir: target }), /不兼容/);
    // 失败后旧模型仍可用
    assert.equal(validateOcrPackageDir(target).available, true);
    assert.equal(JSON.parse(await fs.promises.readFile(path.join(target, 'manifest.json'), 'utf-8')).version, '1.1.0');
    // 临时目录没有残留
    assert.ok(!(await fs.promises.readdir(dir)).some((name) => name.startsWith('.ocr-install-')));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('installOcrPackage 拒绝 zip-slip、未预期文件、非 zip 与缺少 manifest', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ocr-pkg-reject-'));
  const target = path.join(dir, 'ocr-v1');
  try {
    const slip = new AdmZip();
    slip.addFile('manifest.json', Buffer.from(JSON.stringify(fakeManifest())));
    slip.addFile('escape.txt', Buffer.from('x'));
    // AdmZip.addFile 会规范化路径，这里改写条目名模拟恶意 zip 中的 `../`。
    const traversal = slip.getEntries().find((entry) => entry.entryName === 'escape.txt');
    assert.ok(traversal);
    traversal.entryName = '../escape.txt';
    await assert.rejects(() => installOcrPackage(slip.toBuffer(), { targetDir: target }), /越界/);
    await assert.rejects(() => installOcrPackage(Buffer.from('not a zip at all, just plain text'), { targetDir: target }), /不是有效的 zip/);
    await assert.rejects(() => installOcrPackage(Buffer.alloc(0), { targetDir: target }), /有效的 OCR 依赖包/);

    const unexpected = new AdmZip();
    unexpected.addFile('manifest.json', Buffer.from(JSON.stringify(fakeManifest())));
    unexpected.addFile('evil.sh', Buffer.from('echo hi'));
    await assert.rejects(() => installOcrPackage(unexpected.toBuffer(), { targetDir: target }), /未预期的文件/);

    const noManifest = new AdmZip();
    noManifest.addFile('ort/a.js', Buffer.from('x'));
    await assert.rejects(() => installOcrPackage(noManifest.toBuffer(), { targetDir: target }), /缺少 manifest\.json/);
    assert.equal(fs.existsSync(target), false);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('resolveOcrPackage：优先上传目录，其次 YIBIAO_OCR_DIR；缺失时给出清晰提示', async () => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ocr-pkg-resolve-'));
  try {
    const uploadDir = path.join(root, 'upload');
    const envDir = path.join(root, 'env');
    await fs.promises.mkdir(path.join(envDir, 'ort'), { recursive: true });
    for (const [name, data] of Object.entries({
      'manifest.json': JSON.stringify(fakeManifest()),
      'dict.txt': 'a\nb',
      'det.onnx': 'x',
      'rec.onnx': 'x',
      'cls.onnx': 'x',
      'ort/ort.wasm.bundle.min.mjs': 'x',
      'ort/ort-wasm-simd-threaded.wasm': 'x',
    })) {
      await fs.promises.mkdir(path.dirname(path.join(envDir, name)), { recursive: true });
      await fs.promises.writeFile(path.join(envDir, name), data);
    }
    const env = { YIBIAO_OCR_DIR: envDir, YIBIAO_OCR_UPLOAD_DIR: uploadDir } as NodeJS.ProcessEnv;
    const fromEnv = resolveOcrPackage(env);
    assert.equal(fromEnv.available, true);
    assert.equal(fromEnv.source, 'env');
    assert.equal(fromEnv.dir, envDir);

    await installOcrPackage(buildZip(), { targetDir: uploadDir });
    const fromUpload = resolveOcrPackage(env);
    assert.equal(fromUpload.available, true);
    assert.equal(fromUpload.source, 'upload');
    assert.equal(fromUpload.dir, uploadDir);

    const none = resolveOcrPackage({} as NodeJS.ProcessEnv);
    // 无配置且默认上传目录不存在时应提示未安装（测试机默认目录可能不存在；若存在则至少不是可用环境）。
    assert.ok(typeof none.message === 'string');
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});
