// 正文新增配图布局份额（移植自桌面 client/electron/shared/imageLayout/index.mjs）：
// 份额为整数百分比，顺序固定为单张图片、图片表格、三列图片、四宫格；余数补位按此顺序。

export const IMAGE_LAYOUTS = Object.freeze([
  Object.freeze({ key: 'single', optionKey: 'useSingleImageLayout' }),
  Object.freeze({ key: 'imageText', optionKey: 'useImageTextLayout' }),
  Object.freeze({ key: 'threeImages', optionKey: 'useThreeImagesLayout' }),
  Object.freeze({ key: 'fourImages', optionKey: 'useFourImagesLayout' }),
] as const);

export type ImageLayoutKey = (typeof IMAGE_LAYOUTS)[number]['key'];
export type ImageLayoutOptionKey = (typeof IMAGE_LAYOUTS)[number]['optionKey'];
export type ImageLayoutShares = Record<ImageLayoutKey, number>;

export interface ImageLayoutOptions {
  imageQuantity?: number;
  useSingleImageLayout?: boolean;
  useImageTextLayout?: boolean;
  useThreeImagesLayout?: boolean;
  useFourImagesLayout?: boolean;
}

export interface ImageLayoutAssignment {
  sectionId: string;
  layout: ImageLayoutKey;
  /** 该布局在 Web Markdown 正文里允许生成的图片张数。 */
  maxFigures: number;
}

export interface ImageLayoutQuota extends ImageLayoutShares {
  total_groups: number;
  assignments: ImageLayoutAssignment[];
}

function toShares(values: number[]): ImageLayoutShares {
  return Object.fromEntries(IMAGE_LAYOUTS.map(({ key }, index) => [key, values[index]])) as unknown as ImageLayoutShares;
}

/** 配图比例档位的默认份额；份额为 0 的布局视为关闭，不可开启。 */
export function getDefaultImageLayoutShares(imageQuantity: number): ImageLayoutShares {
  const quantity = Number(imageQuantity) || 0;
  if (quantity <= 0) return toShares([0, 0, 0, 0]);
  if (quantity >= 60) return toShares([40, 30, 20, 10]);
  if (quantity >= 40) return toShares([50, 30, 20, 0]);
  if (quantity >= 20) return toShares([80, 20, 0, 0]);
  return toShares([100, 0, 0, 0]);
}

/** 被用户关闭布局的默认份额求和后整数均分给仍开启的布局；结果只取决于关闭了哪些布局。 */
export function resolveImageLayoutShares(options: ImageLayoutOptions | undefined): ImageLayoutShares {
  const defaults = getDefaultImageLayoutShares(options?.imageQuantity ?? 0);
  const enabled = IMAGE_LAYOUTS.filter(({ key, optionKey }) => defaults[key] > 0 && options?.[optionKey] !== false);
  const removed = IMAGE_LAYOUTS.reduce((sum, layout) => sum + (enabled.includes(layout) ? 0 : defaults[layout.key]), 0);
  const shares = toShares([0, 0, 0, 0]);
  if (!enabled.length) return shares;
  const base = Math.floor(removed / enabled.length);
  const remainder = removed % enabled.length;
  enabled.forEach(({ key }, index) => {
    shares[key] = defaults[key] + base + (index < remainder ? 1 : 0);
  });
  return shares;
}

/** 按份额分配组数：先向下取整，剩余组按余数降序补齐，同余数按布局顺序；整数余数避免浮点误差。 */
export function allocateImageLayoutGroups(total: number, shares: ImageLayoutShares | undefined): ImageLayoutShares {
  const hasShare = IMAGE_LAYOUTS.some(({ key }) => (shares?.[key] || 0) > 0);
  const count = hasShare ? Math.max(0, Math.floor(Number(total) || 0)) : 0;
  const groups = IMAGE_LAYOUTS.map(({ key }) => Math.floor(count * (shares?.[key] || 0) / 100));
  const remaining = count - groups.reduce((sum, value) => sum + value, 0);
  const order = IMAGE_LAYOUTS.map(({ key }, index) => ({ index, remainder: count * (shares?.[key] || 0) % 100 }))
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index);
  for (const { index } of order.slice(0, remaining)) groups[index] += 1;
  return toShares(groups);
}

/** 从正文生成选项提取配图布局参数；未配置任何布局/数量字段时返回 null（保持旧行为）。 */
export function resolveImageLayoutOptions(source: Record<string, unknown> | undefined): ImageLayoutOptions | null {
  if (!source || typeof source !== 'object') return null;
  const hasAny = ['imageQuantity', 'image_quantity', 'useSingleImageLayout', 'use_single_image_layout',
    'useImageTextLayout', 'use_image_text_layout', 'useThreeImagesLayout', 'use_three_images_layout',
    'useFourImagesLayout', 'use_four_images_layout'].some((key) => source[key] !== undefined);
  if (!hasAny) return null;
  const bool = (value: unknown) => (value === undefined ? undefined : Boolean(value));
  return {
    imageQuantity: Number(source.imageQuantity ?? source.image_quantity ?? 0),
    useSingleImageLayout: bool(source.useSingleImageLayout ?? source.use_single_image_layout),
    useImageTextLayout: bool(source.useImageTextLayout ?? source.use_image_text_layout),
    useThreeImagesLayout: bool(source.useThreeImagesLayout ?? source.use_three_images_layout),
    useFourImagesLayout: bool(source.useFourImagesLayout ?? source.use_four_images_layout),
  };
}

/** 每种布局在 Markdown 正文中可生成的图片张数（单张/图文混排 1 张、三列 3 张、四宫格 4 张）。 */
export function maxFiguresForImageLayout(layout: ImageLayoutKey): number {
  if (layout === 'threeImages') return 3;
  if (layout === 'fourImages') return 4;
  return 1;
}

/** 按候选小节顺序把布局组分配给小节，返回可直接用于配图阶段的小节上限。 */
export function allocateImageLayoutQuota(options: ImageLayoutOptions, sectionIds: string[]): ImageLayoutQuota {
  const shares = resolveImageLayoutShares(options);
  const ids = sectionIds.map((id) => String(id));
  const groups = allocateImageLayoutGroups(ids.length, shares);
  const planned: ImageLayoutKey[] = [];
  for (const { key } of IMAGE_LAYOUTS) {
    for (let index = 0; index < groups[key]; index += 1) planned.push(key);
  }
  const assignments: ImageLayoutAssignment[] = ids.map((sectionId, index) => {
    const layout = planned[index] || 'single';
    return { sectionId, layout, maxFigures: maxFiguresForImageLayout(layout) };
  });
  return { total_groups: ids.length, ...groups, assignments };
}
