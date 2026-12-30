import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allocateImageLayoutGroups,
  allocateImageLayoutQuota,
  getDefaultImageLayoutShares,
  resolveImageLayoutOptions,
  resolveImageLayoutShares,
} from './imageLayout';

test('imageLayout：配图数量档位默认份额（与桌面 shared/imageLayout 一致）', () => {
  assert.deepEqual(getDefaultImageLayoutShares(0), { single: 0, imageText: 0, threeImages: 0, fourImages: 0 });
  assert.deepEqual(getDefaultImageLayoutShares(10), { single: 100, imageText: 0, threeImages: 0, fourImages: 0 });
  assert.deepEqual(getDefaultImageLayoutShares(20), { single: 80, imageText: 20, threeImages: 0, fourImages: 0 });
  assert.deepEqual(getDefaultImageLayoutShares(40), { single: 50, imageText: 30, threeImages: 20, fourImages: 0 });
  assert.deepEqual(getDefaultImageLayoutShares(60), { single: 40, imageText: 30, threeImages: 20, fourImages: 10 });
});

test('imageLayout：关闭布局后按整数余数均分给仍开启布局', () => {
  const shares = resolveImageLayoutShares({
    imageQuantity: 60,
    useSingleImageLayout: false,
    useImageTextLayout: true,
    useThreeImagesLayout: false,
    useFourImagesLayout: true,
  });
  assert.deepEqual(shares, { single: 0, imageText: 60, threeImages: 0, fourImages: 40 });
  assert.deepEqual(resolveImageLayoutShares({
    imageQuantity: 20,
    useSingleImageLayout: false,
    useImageTextLayout: false,
  }), { single: 0, imageText: 0, threeImages: 0, fourImages: 0 });
  assert.deepEqual(resolveImageLayoutShares(undefined), { single: 0, imageText: 0, threeImages: 0, fourImages: 0 });
});

test('imageLayout：按份额和余数分配组数，同余数按布局顺序补位', () => {
  assert.deepEqual(allocateImageLayoutGroups(3, { single: 40, imageText: 30, threeImages: 20, fourImages: 10 }), {
    single: 1, imageText: 1, threeImages: 1, fourImages: 0,
  });
  assert.deepEqual(allocateImageLayoutGroups(10, { single: 40, imageText: 30, threeImages: 20, fourImages: 10 }), {
    single: 4, imageText: 3, threeImages: 2, fourImages: 1,
  });
  assert.deepEqual(allocateImageLayoutGroups(5, { single: 0, imageText: 0, threeImages: 0, fourImages: 0 }), {
    single: 0, imageText: 0, threeImages: 0, fourImages: 0,
  });
});

test('imageLayout：选项解析兼容 camelCase/snake_case，并按小节顺序分配布局上限', () => {
  assert.equal(resolveImageLayoutOptions({ maxFigures: 5 }), null);
  assert.deepEqual(resolveImageLayoutOptions({
    image_quantity: '60',
    use_single_image_layout: false,
    useImageTextLayout: true,
  }), {
    imageQuantity: 60,
    useSingleImageLayout: false,
    useImageTextLayout: true,
    useThreeImagesLayout: undefined,
    useFourImagesLayout: undefined,
  });
  const quota = allocateImageLayoutQuota(
    { imageQuantity: 60, useSingleImageLayout: true, useImageTextLayout: false, useThreeImagesLayout: true, useFourImagesLayout: true },
    ['a', 'b', 'c', 'd'],
  );
  // 关闭 imageText 后默认份额 [40,30,20,10] 的 30 均分给仍开启的 3 项：single 50 / threeImages 30 / fourImages 20
  assert.deepEqual(quota, {
    total_groups: 4,
    single: 2,
    imageText: 0,
    threeImages: 1,
    fourImages: 1,
    assignments: [
      { sectionId: 'a', layout: 'single', maxFigures: 1 },
      { sectionId: 'b', layout: 'single', maxFigures: 1 },
      { sectionId: 'c', layout: 'threeImages', maxFigures: 3 },
      { sectionId: 'd', layout: 'fourImages', maxFigures: 4 },
    ],
  });
});
