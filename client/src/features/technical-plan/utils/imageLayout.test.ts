import assert from 'node:assert/strict';
import test from 'node:test';
import { getDefaultImageLayoutShares, resolveImageLayoutShares } from './imageLayout';

test('配图布局：比例档位默认份额与服务端一致', () => {
  assert.deepEqual(getDefaultImageLayoutShares(0), { single: 0, imageText: 0, threeImages: 0, fourImages: 0 });
  assert.deepEqual(getDefaultImageLayoutShares(30), { single: 80, imageText: 20, threeImages: 0, fourImages: 0 });
  assert.deepEqual(getDefaultImageLayoutShares(40), { single: 50, imageText: 30, threeImages: 20, fourImages: 0 });
  assert.deepEqual(getDefaultImageLayoutShares(60), { single: 40, imageText: 30, threeImages: 20, fourImages: 10 });
});

test('配图布局：关闭部分布局后剩余份额按整数余数重分配', () => {
  assert.deepEqual(resolveImageLayoutShares({
    imageQuantity: 60,
    useSingleImageLayout: false,
    useImageTextLayout: true,
    useThreeImagesLayout: false,
    useFourImagesLayout: true,
  }), { single: 0, imageText: 60, threeImages: 0, fourImages: 40 });
  assert.deepEqual(resolveImageLayoutShares({ imageQuantity: 30, useSingleImageLayout: false }), {
    single: 0,
    imageText: 100,
    threeImages: 0,
    fourImages: 0,
  });
  assert.deepEqual(resolveImageLayoutShares({
    imageQuantity: 30,
    useSingleImageLayout: false,
    useImageTextLayout: false,
  }), { single: 0, imageText: 0, threeImages: 0, fourImages: 0 });
});
