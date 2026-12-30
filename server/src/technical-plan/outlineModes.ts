// 成册模式与叶子内容分类（移植自桌面 outlineFormatExtraction.cjs / technicalPlanOutline.cjs）。
//
// 成册模式：
//  - aligned（Web 原有默认）：按技术评分项对齐生成技术方案目录（等价于技术标评分对齐）；
//  - response-file：完整投标文件，保留全部非 post_award 叶子（商务表单 + 技术方案 + 报价等）；
//  - standalone-technical：技术文件独立成册，只保留 ai-generate 与 engineering-appendix 叶子；
//  - standalone-business：商务标独立成册，保留商务/资格/报价类叶子。
//
// 叶子内容模式（content_mode）：桌面 13 类 + Web 原有 point-to-point/other 兼容。

export const OUTLINE_MODES = ['aligned', 'response-file', 'standalone-technical', 'standalone-business'] as const;
export type OutlineMode = (typeof OUTLINE_MODES)[number];

export const OUTLINE_MODE_LABELS: Record<OutlineMode, string> = {
  aligned: '技术方案（评分对齐）',
  'response-file': '完整投标文件',
  'standalone-technical': '技术文件独立成册',
  'standalone-business': '商务标独立成册',
};

export const OUTLINE_CONTENT_MODES = [
  'ai-generate',
  'template-fill',
  'bid-letter',
  'policy-declaration',
  'product-config-list',
  'priced-boq',
  'bid-opening-summary',
  'itemized-pricing',
  'energy-eco-list',
  'engineering-appendix',
  'rule-page',
  'directory-generate',
  'manual-fill',
  'point-to-point',
  'other',
  'unclassified',
] as const;
export type OutlineContentMode = (typeof OUTLINE_CONTENT_MODES)[number];

const CONTENT_MODE_SET = new Set<string>(OUTLINE_CONTENT_MODES);

/** 未分类占位态：仅用于用户在目录中新增/调整后等待独立分类任务的叶子，不代表正式生成方式。 */
export const UNCLASSIFIED_CONTENT_MODE = 'unclassified';
export const OUTLINE_CONTENT_MODE_LABELS: Record<OutlineContentMode, string> = {
  'ai-generate': '通用AI生成',
  'template-fill': '通用模板填写',
  'bid-letter': '投标书/投标函',
  'policy-declaration': '政策类声明函',
  'product-config-list': '投标产品配置清单',
  'priced-boq': '已标价工程量清单',
  'bid-opening-summary': '开标一览表',
  'itemized-pricing': '开标分项一览表',
  'energy-eco-list': '节能环保清单',
  'engineering-appendix': '工程附表',
  'rule-page': '规则和页码',
  'directory-generate': '目录生成',
  'manual-fill': '人工填写',
  'point-to-point': '点对点应答',
  other: '其他',
  unclassified: '待分类',
};
export const RULE_BASES = ['technical', 'business', 'both'] as const;
export type RuleBasis = (typeof RULE_BASES)[number];
export const APPENDIX_SPEC_CONTENT_MODES = new Set<string>([
  'engineering-appendix',
  'priced-boq',
  'bid-opening-summary',
  'itemized-pricing',
  'bid-letter',
  'policy-declaration',
  'product-config-list',
  'energy-eco-list',
]);

// 技术方案正文类叶子：内容由 AI 生成 HTML/正文，不进入商务模板。
export const TECHNICAL_CONTENT_MODES = new Set<string>(['ai-generate', 'engineering-appendix']);
// 商务标独立成册默认保留的叶子（与桌面 BUSINESS_DEFAULT_CONTENT_MODES 一致）。
export const BUSINESS_CONTENT_MODES = new Set<string>([
  'template-fill',
  'bid-letter',
  'policy-declaration',
  'product-config-list',
  'priced-boq',
  'bid-opening-summary',
  'itemized-pricing',
  'energy-eco-list',
  'rule-page',
  'directory-generate',
  'manual-fill',
]);
// 需要从招标 Word 原件抽章进入商务模板的叶子（排除技术正文、目录生成）。
export const TEMPLATE_EXTRACTABLE_CONTENT_MODES = new Set<string>([
  'template-fill',
  'bid-letter',
  'policy-declaration',
  'product-config-list',
  'priced-boq',
  'bid-opening-summary',
  'itemized-pricing',
  'energy-eco-list',
  'rule-page',
  'manual-fill',
]);

export function isValidOutlineMode(value: unknown): value is OutlineMode {
  return typeof value === 'string' && (OUTLINE_MODES as readonly string[]).includes(value);
}

export function normalizeOutlineMode(value: unknown, fallback: OutlineMode = 'aligned'): OutlineMode {
  return isValidOutlineMode(value) ? value : fallback;
}

export function isHtmlBodyContentMode(value: unknown): boolean {
  return TECHNICAL_CONTENT_MODES.has(String(value || ''));
}

export function normalizeOutlineContentModeValue(value: unknown): OutlineContentMode {
  const text = String(value || '').trim();
  if (CONTENT_MODE_SET.has(text)) return text as OutlineContentMode;
  return 'ai-generate';
}

export interface ModeFilterableItem {
  id?: string;
  title?: string;
  contentMode?: string;
  content_mode?: string;
  ruleBasis?: string;
  rule_basis?: string;
  post_award?: boolean;
  postAward?: boolean;
  children?: ModeFilterableItem[];
  [key: string]: unknown;
}

function itemContentMode(item: ModeFilterableItem): string {
  return String(item.contentMode ?? item.content_mode ?? 'ai-generate');
}

/**
 * 按成册模式裁剪目录树（移植桌面 filterOutlineByMode）：
 *  - 剔除 post_award（中标后使用）条目；
 *  - 叶子按模式过滤；父节点在子节点全部被剔除后一并剔除；
 *  - 重新编号 id（1 / 1.1 / 1.1.1），与 Web 大纲层级编号一致。
 * aligned 模式不做裁剪，原样返回（仅克隆）。
 */
export function filterOutlineByMode<T extends ModeFilterableItem>(items: T[], mode: OutlineMode | string): T[] {
  if (!Array.isArray(items) || !items.length) return [];
  if (mode === 'aligned') return renumberOutlineTree(items);
  const keepLeaf = (item: T): boolean => {
    const contentMode = itemContentMode(item);
    if (mode === 'standalone-technical') return TECHNICAL_CONTENT_MODES.has(contentMode);
    if (mode === 'standalone-business') return BUSINESS_CONTENT_MODES.has(contentMode);
    return true; // response-file：保留全部非 post_award 叶子
  };
  const visit = (nodes: T[]): T[] =>
    nodes.flatMap((item) => {
      if (item.post_award === true || item.postAward === true) return [] as T[];
      const children = (Array.isArray(item.children) ? item.children : []) as T[];
      if (!children.length) return keepLeaf(item) ? [item] : ([] as T[]);
      const nextChildren = visit(children);
      if (!nextChildren.length) return [] as T[];
      return [{ ...item, children: nextChildren }];
    });
  return renumberOutlineTree(visit(items));
}

/** 按树位置重算层级编号 id（保留其余字段）。 */
export function renumberOutlineTree<T extends ModeFilterableItem>(items: T[], parent = ''): T[] {
  return (items || []).map((item, index) => {
    const id = parent ? `${parent}.${index + 1}` : `${index + 1}`;
    const next = { ...item, id } as T;
    if (Array.isArray(item.children) && item.children.length) {
      next.children = renumberOutlineTree(item.children, id);
    } else {
      delete next.children;
    }
    return next;
  });
}

/** 收集目录树全部叶子（无 children 的节点）。 */
export function collectOutlineLeaves<T extends ModeFilterableItem>(items: T[], path: T[] = [], out: Array<{ item: T; path: T[]; level: number }> = []): Array<{ item: T; path: T[]; level: number }> {
  (items || []).forEach((item) => {
    const nextPath = [...path, item];
    if (Array.isArray(item.children) && item.children.length) {
      collectOutlineLeaves(item.children, nextPath, out);
    } else {
      out.push({ item, path: nextPath, level: nextPath.length });
    }
  });
  return out;
}

/**
 * 模式提示词约束（注入目录生成共享上下文与最终审核）。
 * aligned 返回空串，保持 Web 原有技术方案目录提示词不变。
 */
export function buildOutlineModeInstruction(mode: OutlineMode | string): string {
  switch (mode) {
    case 'standalone-technical':
      return '成册模式：技术文件独立成册。目录只保留投标人自行编写的技术方案正文与工程附表（content_mode 仅可为 ai-generate 或 engineering-appendix）；不要生成商务表单、资格证明、报价清单、投标函、声明函、目录页等商务类章节。';
    case 'standalone-business':
      return '成册模式：商务标独立成册。目录只保留商务、资格、报价类章节（content_mode 为 template-fill、bid-letter、policy-declaration、product-config-list、priced-boq、bid-opening-summary、itemized-pricing、energy-eco-list、rule-page、directory-generate、manual-fill 之一）；不要生成技术方案正文或工程附表章节。';
    case 'response-file':
      return '成册模式：完整投标文件。目录须覆盖招标文件规定的投标文件全部组成章节（封面、投标函、资格证明、商务表单、报价清单、技术方案、工程附表、目录页等），按招标文件规定的先后顺序排列；每个叶子必须标注正确的 content_mode；中标后签订合同或履约阶段才使用的章节标记 post_award=true。';
    default:
      return '';
  }
}
