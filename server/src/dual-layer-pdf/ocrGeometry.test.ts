import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boundsOf,
  isCoveredByNativeText,
  nativeTextBounds,
  ocrLineToText,
  regionToPixels,
  type Quad,
} from './ocrGeometry';

test('ocrLineToText：区域像素坐标换算为页面文字矩阵（原点左下）', () => {
  // 页面 600x800，图片区域（磅，左上原点）从 (100, 200) 开始，OCR 渲染 200dpi → scale=200/72。
  const scale = 200 / 72;
  const region = { x: 100, y: 200, width: 200, height: 80 };
  const quad: Quad = [[0, 0], [200, 0], [200, 40], [0, 40]];
  const text = ocrLineToText({ text: '识别结果', score: 0.95, quad }, { region, pageHeight: 800, scale });
  assert.ok(text);
  assert.equal(text.text, '识别结果');
  // 区域左上角 → 页面坐标 (100, 800-200=600)；区域左下角 → (100, 800-240=560)。
  assert.ok(Math.abs(text.matrix[4] - 100) < 0.01);
  assert.ok(Math.abs(text.matrix[5] - (800 - (200 + 40 / scale))) < 0.01);
  // 字号 = 行高（40px / scale）。
  assert.ok(Math.abs(Math.hypot(text.matrix[2], text.matrix[3]) - 40 / scale) < 0.01);
  // advance = 行宽（200px / scale）。
  assert.ok(Math.abs(text.advance - 200 / scale) < 0.01);
});

test('ocrLineToText：退化四边形返回 null', () => {
  const degenerate: Quad = [[0, 0], [0, 0], [0, 0], [0, 0]];
  assert.equal(ocrLineToText({ text: 'x', score: 1, quad: degenerate }, {
    region: { x: 0, y: 0, width: 10, height: 10 },
    pageHeight: 100,
    scale: 2,
  }), null);
});

test('nativeTextBounds 与 isCoveredByNativeText 跳过被正文覆盖的文字框', () => {
  const native = { matrix: [10, 0, 0, 10, 50, 700] as [number, number, number, number, number, number], advance: 100 };
  const bounds = nativeTextBounds(native);
  assert.ok(Math.abs(bounds.x - 50) < 0.001);
  assert.ok(Math.abs(bounds.y - 700) < 0.001);
  assert.ok(Math.abs(bounds.width - 100) < 0.001);
  assert.ok(Math.abs(bounds.height - 10) < 0.001);

  const region = { x: 0, y: 0, width: 400, height: 400 };
  const pageHeight = 842;
  const scale = 1;
  const toPage = ([x, y]: [number, number]): [number, number] => [region.x + x / scale, pageHeight - (region.y + y / scale)];
  // 画在页面 (50,700)-(150,710) 的文字框：在左上原点的区域像素里 y = 842-710 .. 842-700。
  const covering: Quad = [[50, pageHeight - 710], [150, pageHeight - 710], [150, pageHeight - 700], [50, pageHeight - 700]];
  assert.equal(isCoveredByNativeText(covering, [bounds], toPage), true);
  const elsewhere: Quad = [[200, 100], [260, 100], [260, 120], [200, 120]];
  assert.equal(isCoveredByNativeText(elsewhere, [bounds], toPage), false);
  assert.deepEqual(boundsOf([[0, 0], [4, 0], [4, 2]]), { x: 0, y: 0, width: 4, height: 2 });
});

test('regionToPixels 向外取整并限制最小 1 像素', () => {
  assert.deepEqual(regionToPixels({ x: 1.2, y: 2.8, width: 3.4, height: 0.01 }, 2), { x: 2, y: 5, width: 7, height: 1 });
  assert.deepEqual(regionToPixels({ x: -5, y: -1, width: 1, height: 1 }, 3), { x: 0, y: 0, width: 3, height: 3 });
});
