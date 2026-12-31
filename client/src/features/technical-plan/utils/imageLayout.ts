export type ContentImageLayoutKey = 'single' | 'imageText' | 'threeImages' | 'fourImages';

export interface ImageLayoutShares {
  single: number;
  imageText: number;
  threeImages: number;
  fourImages: number;
}

interface ImageLayoutOptionsLike {
  imageQuantity: number;
  useSingleImageLayout?: boolean;
  useImageTextLayout?: boolean;
  useThreeImagesLayout?: boolean;
  useFourImagesLayout?: boolean;
}

export const IMAGE_LAYOUT_OPTIONS = [
  { key: 'single', optionKey: 'useSingleImageLayout', label: '单张图片' },
  { key: 'imageText', optionKey: 'useImageTextLayout', label: '图片表格' },
  { key: 'threeImages', optionKey: 'useThreeImagesLayout', label: '三列图片' },
  { key: 'fourImages', optionKey: 'useFourImagesLayout', label: '四宫格' },
] as const;

function toShares(values: number[]): ImageLayoutShares {
  return {
    single: values[0] || 0,
    imageText: values[1] || 0,
    threeImages: values[2] || 0,
    fourImages: values[3] || 0,
  };
}

/** 与服务端/桌面一致的配图比例默认份额；0 表示不启用布局分档。 */
export function getDefaultImageLayoutShares(imageQuantity: number): ImageLayoutShares {
  const quantity = Number(imageQuantity) || 0;
  if (quantity <= 0) return toShares([0, 0, 0, 0]);
  if (quantity >= 60) return toShares([40, 30, 20, 10]);
  if (quantity >= 40) return toShares([50, 30, 20, 0]);
  if (quantity >= 20) return toShares([80, 20, 0, 0]);
  return toShares([100, 0, 0, 0]);
}

/** 被关闭的布局份额按整数余数均分给仍开启的布局。 */
export function resolveImageLayoutShares(options: ImageLayoutOptionsLike): ImageLayoutShares {
  const defaults = getDefaultImageLayoutShares(options.imageQuantity);
  const enabled = IMAGE_LAYOUT_OPTIONS.filter(({ key, optionKey }) => defaults[key] > 0 && options[optionKey] !== false);
  const removed = IMAGE_LAYOUT_OPTIONS.reduce((sum, layout) => sum + (enabled.includes(layout) ? 0 : defaults[layout.key]), 0);
  const shares = toShares([0, 0, 0, 0]);
  if (!enabled.length) return shares;
  const base = Math.floor(removed / enabled.length);
  const remainder = removed % enabled.length;
  enabled.forEach(({ key }, index) => {
    shares[key] = defaults[key] + base + (index < remainder ? 1 : 0);
  });
  return shares;
}
