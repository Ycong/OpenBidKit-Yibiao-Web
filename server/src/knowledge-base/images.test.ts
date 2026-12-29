import assert from 'node:assert/strict';
import test from 'node:test';
import {
  KNOWLEDGE_IMAGE_MAX_BYTES,
  detectRasterImageMime,
  imageDirectoryFromFilePath,
  isSvgImageContent,
  normalizeKnowledgeImageTags,
  parseKnowledgeImageTags,
  resolveScopedKnowledgePath,
  validateKnowledgeImageBuffer,
  knowledgeImageMimeFromFileName,
} from './images';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const GIF = Buffer.from('GIF89a', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP', 'latin1')]);
const BMP = Buffer.from([0x42, 0x4d, 0, 0]);

test('images: 栅格图片按魔数识别并校验声明的 MIME', () => {
  assert.equal(detectRasterImageMime(PNG), 'image/png');
  assert.equal(detectRasterImageMime(JPEG), 'image/jpeg');
  assert.equal(detectRasterImageMime(GIF), 'image/gif');
  assert.equal(detectRasterImageMime(WEBP), 'image/webp');
  assert.equal(detectRasterImageMime(BMP), 'image/bmp');
  assert.equal(detectRasterImageMime(Buffer.from('not image')), null);

  const png = validateKnowledgeImageBuffer(PNG, 'image/png', 'a.png');
  assert.equal(png.mimeType, 'image/png');
  assert.equal(png.extension, '.png');
  const jpeg = validateKnowledgeImageBuffer(JPEG, 'image/jpg', 'a.jpg');
  assert.equal(jpeg.mimeType, 'image/jpeg');
  assert.equal(jpeg.extension, '.jpg');
  assert.throws(() => validateKnowledgeImageBuffer(JPEG, 'image/png', 'a.png'), /图片格式与内容不符/);
  assert.throws(() => validateKnowledgeImageBuffer(PNG, 'application/pdf', 'a.pdf'), /不支持的图片格式/);
  assert.throws(() => validateKnowledgeImageBuffer(Buffer.alloc(0), 'image/png', 'a.png'), /图片内容为空/);
});

test('images: 非图片 MIME 时按扩展名回退推断（浏览器 octet-stream 上传）', () => {
  assert.equal(knowledgeImageMimeFromFileName('A.PNG'), 'image/png');
  assert.equal(knowledgeImageMimeFromFileName('a.txt'), '');
  const result = validateKnowledgeImageBuffer(JPEG, 'application/octet-stream', 'photo.jpeg');
  assert.equal(result.mimeType, 'image/jpeg');
  assert.throws(
    () => validateKnowledgeImageBuffer(JPEG, 'application/octet-stream', 'photo.png'),
    /图片格式与内容不符/,
  );
  assert.throws(
    () => validateKnowledgeImageBuffer(JPEG, 'application/octet-stream', 'photo.txt'),
    /不支持的图片格式/,
  );
});

test('images: SVG 需以 svg 标签开头，大小上限 20MB', () => {
  const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.equal(isSvgImageContent(svg), true);
  assert.equal(isSvgImageContent(Buffer.from('hello')), false);
  const result = validateKnowledgeImageBuffer(svg, 'image/svg+xml', 'a.svg');
  assert.equal(result.mimeType, 'image/svg+xml');
  assert.throws(() => validateKnowledgeImageBuffer(Buffer.from('hello'), 'image/svg+xml', 'a.svg'), /图片格式与内容不符/);
  assert.equal(KNOWLEDGE_IMAGE_MAX_BYTES, 20 * 1024 * 1024);
  const oversized = Buffer.concat([PNG, Buffer.alloc(KNOWLEDGE_IMAGE_MAX_BYTES)]);
  assert.throws(() => validateKnowledgeImageBuffer(oversized, 'image/png', 'big.png'), /超过 20MB 限制/);
});

test('images: 标签规范化、去重并支持 JSON 解析容错', () => {
  assert.deepEqual(normalizeKnowledgeImageTags(' 建筑 , 施工，建筑\n夜景,, '), ['建筑', '施工', '夜景']);
  assert.deepEqual(normalizeKnowledgeImageTags(['A', 'a', ' b ', '']), ['A', 'b']);
  assert.deepEqual(normalizeKnowledgeImageTags(undefined), []);
  assert.deepEqual(parseKnowledgeImageTags('["x","y"]'), ['x', 'y']);
  assert.deepEqual(parseKnowledgeImageTags('not-json'), []);
  assert.deepEqual(parseKnowledgeImageTags('{"a":1}'), []);
  assert.deepEqual(parseKnowledgeImageTags(['z']), ['z']);
  assert.equal(normalizeKnowledgeImageTags(Array.from({ length: 150 }, (_, i) => `t${i}`)).length, 100);
});

test('images: 作用域路径拒绝穿越与越界，图片目录解析受限', () => {
  const root = '/srv/yibiao/shared/knowledge-base';
  assert.equal(resolveScopedKnowledgePath(root, 'images/kbimg-1/source.png'), `${root}/images/kbimg-1/source.png`);
  assert.equal(resolveScopedKnowledgePath(root, 'images/../evil.png'), null);
  assert.equal(resolveScopedKnowledgePath(root, '../outside.png'), null);
  assert.equal(resolveScopedKnowledgePath(root, ''), null);
  assert.equal(resolveScopedKnowledgePath(root, '/etc/passwd'), null);
  assert.equal(imageDirectoryFromFilePath('images/kbimg-1/source.png'), 'images/kbimg-1');
  assert.equal(imageDirectoryFromFilePath('images\\kbimg-2\\thumb.jpg'), 'images/kbimg-2');
  assert.equal(imageDirectoryFromFilePath('source.png'), '');
  assert.equal(imageDirectoryFromFilePath(''), '');
});
