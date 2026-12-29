import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AI_IMAGE_MAX_BYTES,
  AI_IMAGE_MAX_COUNT,
  formatAiImageSize,
  isSupportedAiImageFile,
  validateAiImageFileList,
} from './imageAttachmentValidation';

function fakeFile(name: string, type: string, size: number): File {
  return { name, type, size } as File;
}

test('图片附件校验：无图时返回空结果', () => {
  const result = validateAiImageFileList([]);
  assert.deepEqual(result.accepted, []);
  assert.deepEqual(result.errors, []);
});

test('图片附件校验：多张合法图片通过', () => {
  const files = [
    fakeFile('a.png', 'image/png', 1024),
    fakeFile('b.jpg', 'image/jpeg', 2048),
    fakeFile('c.webp', 'image/webp', 4096),
    fakeFile('d.gif', 'image/gif', 512),
    fakeFile('e.bmp', 'image/bmp', 300),
  ];
  const result = validateAiImageFileList(files);
  assert.equal(result.accepted.length, files.length);
  assert.deepEqual(result.errors, []);
  assert.ok(files.every((file) => isSupportedAiImageFile(file)));
});

test('图片附件校验：超过数量上限时截断并报错', () => {
  const files = Array.from({ length: 3 }, (_, index) => fakeFile(`图${index}.png`, 'image/png', 100));
  const result = validateAiImageFileList(files, AI_IMAGE_MAX_COUNT - 1);
  assert.equal(result.accepted.length, 1);
  assert.match(result.errors[0], new RegExp(`最多上传 ${AI_IMAGE_MAX_COUNT} 张图片`));
});

test('图片附件校验：非法类型与空文件被拒绝', () => {
  const result = validateAiImageFileList([
    fakeFile('vector.svg', 'image/svg+xml', 100),
    fakeFile('note.txt', 'text/plain', 100),
    fakeFile('empty.png', 'image/png', 0),
  ]);
  assert.equal(result.accepted.length, 0);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0], /格式不支持/);
  assert.match(result.errors[2], /内容为空/);
});

test('图片附件校验：超过单张大小上限被拒绝', () => {
  const result = validateAiImageFileList([fakeFile('big.png', 'image/png', AI_IMAGE_MAX_BYTES + 1)]);
  assert.equal(result.accepted.length, 0);
  assert.match(result.errors[0], /不能超过 10\.0 MB/);
  assert.equal(formatAiImageSize(AI_IMAGE_MAX_BYTES), '10.0 MB');
});

test('图片附件校验：缺少 MIME 时按扩展名识别', () => {
  const result = validateAiImageFileList([fakeFile('photo.JPG', '', 100)]);
  assert.equal(result.accepted.length, 1);
});
