import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachUploadedOriginalBytes } from './multipart';
import type { ParsedImport } from './parser';

function parsed(fileName: string): ParsedImport {
  return { fileName, markdown: '内容', parserLabel: '本地解析', chars: 2, hash: 'hash', fallbackToLocal: true };
}

test('attachUploadedOriginalBytes: 直接上传的 .docx 保留原件字节，供多原件定位/抽章', () => {
  const docx = parsed('招标文件.docx');
  const bytes = Buffer.from('PK\u0003\u0004docx-bytes');
  attachUploadedOriginalBytes(docx, '.docx', bytes);
  assert.equal(docx.sourceDocxBytes, bytes);
  attachUploadedOriginalBytes(docx, '.DOCX', Buffer.from('again'));
  assert.equal(docx.sourceDocxBytes!.toString(), 'again');
});

test('attachUploadedOriginalBytes: 非 docx（文字版 PDF/文本）不写入 Word 原件字节', () => {
  const pdf = parsed('招标文件.pdf');
  attachUploadedOriginalBytes(pdf, '.pdf', Buffer.from('pdf'));
  assert.equal(pdf.sourceDocxBytes, undefined);
  const txt = parsed('招标文件.txt');
  attachUploadedOriginalBytes(txt, '.txt', Buffer.from('txt'));
  assert.equal(txt.sourceDocxBytes, undefined);
});
