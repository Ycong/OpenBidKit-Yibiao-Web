import assert from 'node:assert/strict';
import test from 'node:test';
import { createDuplicateSourceFileIdentity } from './sourceFileIdentity';

test('查重选文件：同内容同文件名的两次选择生成不同 fileId，且共享内容哈希', () => {
  const buffer = Buffer.from('same bid content');
  const first = createDuplicateSourceFileIdentity(buffer, 'bid.docx');
  const second = createDuplicateSourceFileIdentity(buffer, 'bid.docx');
  assert.notEqual(first.fileId, second.fileId);
  assert.equal(first.contentHash, second.contentHash);
});

test('查重选文件：同一 nonce 结果确定，不同文件名生成不同 fileId', () => {
  const buffer = Buffer.from('same bid content');
  const first = createDuplicateSourceFileIdentity(buffer, 'bid-a.docx', 'fixed-nonce');
  const repeat = createDuplicateSourceFileIdentity(buffer, 'bid-a.docx', 'fixed-nonce');
  const renamed = createDuplicateSourceFileIdentity(buffer, 'bid-b.docx', 'fixed-nonce');
  assert.deepEqual(first, repeat);
  assert.notEqual(first.fileId, renamed.fileId);
  assert.equal(first.contentHash, renamed.contentHash);
});
