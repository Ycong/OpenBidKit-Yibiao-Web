import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  convertOfficeToPdf,
  isAbortError,
  renderPdfPages,
  resolveLibreOfficePath,
  transcodePngPagesToJpeg,
} from './render';
import { resolveChromiumExecutable } from '../illustration/render';

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8zwACTGCSAQANHQEDgslx/wAAAABJRU5ErkJggg==', 'base64');

/** 测试用假转码：把 PNG 换成一个极小的 JPEG，模拟 Chromium Canvas 的输出。 */
async function fakeTranscode(pngPaths: string[]): Promise<string[]> {
  const jpegPaths: string[] = [];
  for (const pngPath of pngPaths) {
    const jpegPath = pngPath.replace(/\.png$/i, '.jpg');
    await fs.promises.writeFile(jpegPath, TINY_JPEG);
    await fs.promises.rm(pngPath, { force: true });
    jpegPaths.push(jpegPath);
  }
  return jpegPaths;
}

async function makeStub(dir: string, name: string, body: string): Promise<string> {
  const file = path.join(dir, name);
  await fs.promises.writeFile(file, `#!/bin/sh\n${body}\n`);
  await fs.promises.chmod(file, 0o755);
  return file;
}

test('renderPdfPages：调用 mutool draw 并按页序返回 JPEG；缺 mutool 报 MUTOOL_MISSING', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlp-render-test-'));
  try {
    const argsLog = path.join(dir, 'args.txt');
    const stub = await makeStub(dir, 'mutool', `
echo "$@" > "${argsLog}"
out=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-o" ]; then out="$a"; fi
  prev="$a"
done
dir=$(dirname "$out")
mkdir -p "$dir"
cp "${path.join(dir, 'tiny.png')}" "$dir/page-00001.png"
cp "${path.join(dir, 'tiny.png')}" "$dir/page-00002.png"
`);
    await fs.promises.writeFile(path.join(dir, 'tiny.png'), TINY_PNG);
    const outDir = path.join(dir, 'pages');
    const files = await renderPdfPages({ command: stub, pdfPath: path.join(dir, 'in.pdf'), outputDir: outDir, dpi: 150, transcode: fakeTranscode });
    assert.equal(files.length, 2);
    assert.match(path.basename(files[0]), /^page-00001\.jpg$/);
    assert.match(path.basename(files[1]), /^page-00002\.jpg$/);
    const args = await fs.promises.readFile(argsLog, 'utf-8');
    assert.match(args, /draw -r 150 -o .*page-%05d\.png .*in\.pdf/);

    await assert.rejects(
      () => renderPdfPages({ command: path.join(dir, 'missing-mutool'), pdfPath: path.join(dir, 'in.pdf'), outputDir: outDir }),
      (error: unknown) => (error as { code?: string }).code === 'MUTOOL_MISSING',
    );
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('renderPdfPages：渲染失败带出 stderr，空输出报错', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlp-render-fail-'));
  try {
    const failing = await makeStub(dir, 'mutool-fail', 'echo "cannot open file" >&2; exit 1');
    await assert.rejects(
      () => renderPdfPages({ command: failing, pdfPath: path.join(dir, 'in.pdf'), outputDir: path.join(dir, 'out'), transcode: fakeTranscode }),
      /渲染 PDF 页面失败[\s\S]*cannot open file/,
    );
    const empty = await makeStub(dir, 'mutool-empty', 'exit 0');
    await assert.rejects(
      () => renderPdfPages({ command: empty, pdfPath: path.join(dir, 'in.pdf'), outputDir: path.join(dir, 'out2'), transcode: fakeTranscode }),
      /未渲染出任何有效页面/,
    );
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('renderPdfPages：取消会终止子进程并返回 AbortError', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlp-render-abort-'));
  try {
    const slow = await makeStub(dir, 'mutool-slow', 'sleep 10');
    const controller = new AbortController();
    const running = renderPdfPages({
      command: slow,
      pdfPath: path.join(dir, 'in.pdf'),
      outputDir: path.join(dir, 'out'),
      signal: controller.signal,
      transcode: fakeTranscode,
    });
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(() => running, (error: unknown) => isAbortError(error));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('transcodePngPagesToJpeg：真实 Chromium 把 PNG 转为 JPEG', async (t) => {
  if (!resolveChromiumExecutable()) {
    t.skip('本机未找到 Chromium，跳过真实转码测试');
    return;
  }
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlp-transcode-test-'));
  try {
    const pngPath = path.join(dir, 'page-00001.png');
    await fs.promises.writeFile(pngPath, TINY_PNG);
    const [jpegPath] = await transcodePngPagesToJpeg([pngPath], { quality: 0.85 });
    assert.equal(path.basename(jpegPath), 'page-00001.jpg');
    const bytes = await fs.promises.readFile(jpegPath);
    assert.equal(bytes[0], 0xff);
    assert.equal(bytes[1], 0xd8);
    const { readJpegSize } = await import('./convert');
    assert.deepEqual(readJpegSize(bytes), { width: 2, height: 2 });
    assert.equal(fs.existsSync(pngPath), false);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('convertOfficeToPdf：调用 LibreOffice 无头转换并校验 PDF 头；缺 LibreOffice 明确报错', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dlp-office-test-'));
  try {
    const argsLog = path.join(dir, 'args.txt');
    const stub = await makeStub(dir, 'soffice', `
echo "$@" > "${argsLog}"
outdir=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--outdir" ]; then outdir="$a"; fi
  prev="$a"
done
last=""
for a in "$@"; do last="$a"; done
base=$(basename "$last" .docx)
printf '%%PDF-1.5\\n' > "$outdir/$base.pdf"
`);
    const workDir = path.join(dir, 'work');
    const source = path.join(dir, '示例文档.docx');
    await fs.promises.writeFile(source, Buffer.from('PK\x03\x04fake'));
    const result = await convertOfficeToPdf(source, workDir, { command: stub });
    assert.equal(result.label, 'LibreOffice');
    assert.equal(result.pdfPath, path.join(workDir, 'office-pdf', '示例文档.pdf'));
    assert.equal(await fs.promises.readFile(result.pdfPath, 'utf-8'), '%PDF-1.5\n');
    const args = await fs.promises.readFile(argsLog, 'utf-8');
    assert.match(args, /--headless/);
    assert.match(args, /--convert-to pdf/);
    assert.match(args, /-env:UserInstallation=file:\/\//);

    await assert.rejects(
      () => convertOfficeToPdf(source, workDir, { command: path.join(dir, 'no-such-soffice') }),
      (error: unknown) => (error as { code?: string }).code === 'LIBREOFFICE_MISSING',
    );
    assert.equal(resolveLibreOfficePath({ YIBIAO_LIBREOFFICE_PATH: stub } as NodeJS.ProcessEnv), stub);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
