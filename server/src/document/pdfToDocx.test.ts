import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { convertPdfToDocx, isMutoolAvailable, resolveMutoolPath } from './pdfToDocx';

function makeStub(dir: string, name: string, script: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, script, { mode: 0o755 });
  return file;
}

test('convertPdfToDocx: 调用 mutool convert -F docx 并校验 ZIP 头', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf2docx-'));
  const argsLog = path.join(dir, 'args.txt');
  const stub = makeStub(dir, 'mutool-stub', `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsLog}"\n# 找到 -o 后的输出路径\nout=""\nprev=""\nfor a in "$@"; do if [ "$prev" = "-o" ]; then out="$a"; fi; prev="$a"; done\nprintf 'PK\\003\\004fake' > "$out"\n`);
  const input = path.join(dir, 'tender.pdf');
  const output = path.join(dir, 'out', 'tender.docx');
  fs.writeFileSync(input, '%PDF-1.4');
  await convertPdfToDocx(input, output, { command: stub });
  const args = fs.readFileSync(argsLog, 'utf8').trim().split('\n');
  assert.deepEqual(args, ['convert', '-F', 'docx', '-o', output, input]);
  assert.equal(fs.readFileSync(output).subarray(0, 4).toString('hex'), '504b0304');
});

test('convertPdfToDocx: 输出不是有效 DOCX 时报错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf2docx-'));
  const stub = makeStub(dir, 'mutool-bad', `#!/bin/sh\nout=""\nprev=""\nfor a in "$@"; do if [ "$prev" = "-o" ]; then out="$a"; fi; prev="$a"; done\nprintf 'not a zip' > "$out"\n`);
  const input = path.join(dir, 'tender.pdf');
  fs.writeFileSync(input, '%PDF-1.4');
  await assert.rejects(
    () => convertPdfToDocx(input, path.join(dir, 'tender.docx'), { command: stub }),
    /tender\.pdf：PDF 转 Word 未生成有效 DOCX/,
  );
});

test('convertPdfToDocx: 工具缺失抛 MUTOOL_MISSING', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf2docx-'));
  const input = path.join(dir, 'tender.pdf');
  fs.writeFileSync(input, '%PDF-1.4');
  await assert.rejects(
    () => convertPdfToDocx(input, path.join(dir, 'tender.docx'), { command: path.join(dir, 'missing-mutool') }),
    (error: Error & { code?: string }) => error.code === 'MUTOOL_MISSING',
  );
});

test('resolveMutoolPath: env YIBIAO_MUTOOL_PATH 优先', () => {
  assert.equal(resolveMutoolPath({ YIBIAO_MUTOOL_PATH: '/custom/mutool' } as NodeJS.ProcessEnv), '/custom/mutool');
  assert.equal(typeof isMutoolAvailable({ YIBIAO_MUTOOL_PATH: '/custom/mutool' } as NodeJS.ProcessEnv), 'boolean');
});
