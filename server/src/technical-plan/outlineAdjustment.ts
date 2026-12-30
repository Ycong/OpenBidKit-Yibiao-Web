// P0-4 目录 AI 调整：提示词构造 + 结构调整结果的确定性校验/归一化。
//
// 规则对齐桌面 outlineAdjustmentTask.cjs：
//  - 以当前目录为准，已有节点 id 原样保留；新增节点 id 为 null，由程序分配唯一 id；
//  - 完整根结构 {"outline":[...]}，最多 6 级；title 只写纯标题（自动清理编号与 Markdown #）；
//  - 现有节点的 contentMode / 其他字段保留（未涉及节点不丢字段）；
//  - 结构不合法时在保存前抛错（调用方不会写入 DB，即自动回滚）。
import type { OutlineData, OutlineItem } from './store';
import { normalizeOutlineContentModeValue } from './outlineModes';

export interface OutlineAdjustmentStats {
  beforeNodes: number;
  afterNodes: number;
  added: number;
  removed: number;
  renamed: number;
}

export interface NormalizedOutlineAdjustment {
  outlineData: OutlineData;
  summary: string;
  stats: OutlineAdjustmentStats;
}

const MAX_OUTLINE_DEPTH = 6;

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

function parseAiJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  let content = raw.trim();
  const fenced = content.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n```\s*$/);
  if (fenced) content = fenced[1].trim();
  try {
    return JSON.parse(content);
  } catch {
    throw new Error('AI 返回的目录调整结果不是有效 JSON。');
  }
}

/** 清理模型可能带出的 Markdown 标题/章节编号前缀，只保留纯标题。 */
export function cleanAdjustedTitle(value: unknown): string {
  let title = text(value).replace(/^#+\s*/, '').trim();
  title = title.replace(/^第[一二三四五六七八九十百千零0-9]+[章节篇部分卷]\s*/, '');
  title = title.replace(/^[（(]\s*[一二三四五六七八九十0-9]+\s*[)）]\s*/, '');
  title = title.replace(/^[一二三四五六七八九十]+[、.．]\s*/, '');
  title = title.replace(/^[0-9]+(?:\.[0-9]+)*\.?(?:[、．)）]|\s+)\s*/, '');
  title = title.replace(/^[①-⑳]\s*/, '');
  return title.trim();
}

function collectOutlineIndex(items: OutlineItem[] | undefined, map = new Map<string, OutlineItem>(), order: string[] = []): { map: Map<string, OutlineItem>; order: string[] } {
  for (const item of items || []) {
    const id = text(item?.id);
    if (id) {
      map.set(id, item);
      order.push(id);
    }
    if (item?.children?.length) collectOutlineIndex(item.children, map, order);
  }
  return { map, order };
}

function resolveRootArray(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI 返回的目录调整结果不是 JSON 对象。');
  }
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.outline)) return record.outline;
  const nested = record.outlineData;
  if (nested && typeof nested === 'object' && Array.isArray((nested as Record<string, unknown>).outline)) {
    return (nested as Record<string, unknown>).outline as unknown[];
  }
  throw new Error('AI 返回的目录调整结果缺少 outline 数组。');
}

function resolveRawSummary(parsed: unknown): string {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
  const summary = (parsed as Record<string, unknown>).summary;
  return typeof summary === 'string' ? summary.trim().slice(0, 500) : '';
}

/** 为新增节点分配唯一 id：根节点取最小未用整数；子节点取 parentId.N 的最大已用序号 + 1。 */
function allocateNodeId(parentId: string | null, usedIds: Set<string>): string {
  if (!parentId) {
    let index = 1;
    while (usedIds.has(String(index))) index += 1;
    return String(index);
  }
  let maxSuffix = 0;
  const prefix = `${parentId}.`;
  for (const id of usedIds) {
    if (!id.startsWith(prefix)) continue;
    const rest = id.slice(prefix.length);
    if (!/^\d+$/.test(rest)) continue;
    maxSuffix = Math.max(maxSuffix, Number(rest));
  }
  let index = maxSuffix + 1;
  while (usedIds.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

/**
 * 校验并归一化 AI 目录调整结果。
 * 任何结构问题（空目录、未知 id、重复 id、超过 6 级、空标题）都会抛错，调用方据此中止保存。
 */
export function normalizeAdjustedOutline(current: OutlineData, raw: unknown): NormalizedOutlineAdjustment {
  const parsed = parseAiJson(raw);
  const rootItems = resolveRootArray(parsed);
  if (!rootItems.length) throw new Error('调整后的目录不能为空。');
  const currentRoots = current?.outline || [];
  const currentIndex = collectOutlineIndex(currentRoots);
  const allIds = new Set(currentIndex.order);
  const usedIds = new Set<string>();
  const addedIds: string[] = [];

  const buildNodes = (items: unknown[], level: number, parentId: string | null): OutlineItem[] => {
    if (level > MAX_OUTLINE_DEPTH) {
      throw new Error(`调整后的目录层级超过 ${MAX_OUTLINE_DEPTH} 级，请控制目录深度。`);
    }
    const result: OutlineItem[] = [];
    for (let index = 0; index < items.length; index += 1) {
      const rawItem = items[index];
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        throw new Error(`第 ${index + 1} 个目录节点格式无效。`);
      }
      const record = rawItem as Record<string, unknown>;
      const rawId = text(record.id);
      let id = rawId;
      if (rawId) {
        if (!allIds.has(rawId)) {
          throw new Error(`目录调整结果包含未知节点 id「${rawId}」；新增节点必须将 id 设为 null。`);
        }
        if (usedIds.has(rawId)) {
          throw new Error(`目录调整结果存在重复节点 id「${rawId}」。`);
        }
      } else {
        id = allocateNodeId(parentId, new Set([...allIds, ...usedIds]));
        addedIds.push(id);
      }
      usedIds.add(id);
      const title = cleanAdjustedTitle(record.title);
      if (!title) {
        throw new Error(`目录节点「${rawId || id}」缺少有效标题。`);
      }
      const description = text(record.description) || title;
      const rawChildren = Array.isArray(record.children) ? record.children : [];
      const children = rawChildren.length ? buildNodes(rawChildren, level + 1, id) : [];
      const existing = rawId ? currentIndex.map.get(rawId) : undefined;
      const next: OutlineItem = {
        ...(existing || {}),
        id,
        title,
        description,
      };
      if (children.length) {
        next.children = children;
        if (!existing) delete next.contentMode;
      } else {
        delete next.children;
        if (!existing) {
          const rawMode = record.contentMode ?? record.content_mode;
          next.contentMode = normalizeOutlineContentModeValue(rawMode ?? 'ai-generate');
        }
      }
      if (!existing) {
        const rawAttribute = text(record.outlineAttribute ?? record.outline_attribute);
        if (rawAttribute) next.outlineAttribute = rawAttribute;
        else if (!next.outlineAttribute) next.outlineAttribute = 'technical';
      }
      result.push(next);
    }
    return result;
  };

  const adjustedRoots = buildNodes(rootItems, 1, null);
  if (!adjustedRoots.length) throw new Error('调整后的目录不能为空。');

  const adjustedIndex = collectOutlineIndex(adjustedRoots);
  let renamed = 0;
  for (const [id, node] of adjustedIndex.map.entries()) {
    const before = currentIndex.map.get(id);
    if (before && text(before.title) !== text(node.title)) renamed += 1;
  }
  const removed = currentIndex.order.filter((id) => !adjustedIndex.map.has(id)).length;
  const stats: OutlineAdjustmentStats = {
    beforeNodes: currentIndex.order.length,
    afterNodes: adjustedIndex.order.length,
    added: addedIds.length,
    removed,
    renamed,
  };
  const summary = resolveRawSummary(parsed)
    || `目录调整完成：共 ${stats.afterNodes} 个节点（新增 ${stats.added}、删除 ${stats.removed}、重命名 ${stats.renamed}）。`;
  return {
    outlineData: { ...(current || {}), outline: adjustedRoots },
    summary,
    stats,
  };
}

/** 构造目录 AI 调整提示词（当前目录以纯结构字段送入，避免正文噪声）。 */
export function buildOutlineAdjustmentMessages(
  current: OutlineData,
  requirement: string,
): Array<{ role: 'system' | 'user'; content: string }> {
  const stripForPrompt = (items: OutlineItem[] | undefined): Array<Record<string, unknown>> => (items || []).map((item) => {
    const children = Array.isArray(item.children) && item.children.length ? stripForPrompt(item.children) : [];
    return {
      id: item.id,
      title: item.title,
      description: item.description || '',
      ...(children.length ? { children } : { contentMode: item.contentMode || 'ai-generate' }),
    };
  });
  const system = [
    '你是投标文件技术方案目录调整助手。请基于当前完整目录，按用户调整要求输出调整后的完整目录。',
    '硬性规则：',
    '1. 只做满足要求所需的最小必要调整；未涉及的节点原样保留（id、title、description、contentMode 不变，顺序不变）。',
    '2. 已有节点 id 必须原样保留，不得重编号、不得删除后重建；新增节点的 id 必须为 null，由程序分配；不得发明新 id。',
    '3. 根结构必须是 {"outline":[...]}；每个节点包含 id、title、description（可选，缺省等于 title）、children（有子节点时）；叶子节点可选填 contentMode（ai-generate / template-fill / bid-letter / policy-declaration / product-config-list / priced-boq / bid-opening-summary / itemized-pricing / energy-eco-list / engineering-appendix / rule-page / directory-generate / manual-fill）。',
    '4. 目录最多 6 级；避免新增只有一个子节点的冗余层级。',
    '5. title 只写纯标题，不包含“第一章”“一、”“（一）”“1.1”等编号或 Markdown #。',
    '6. 不要编造与调整要求无关的新章节；不要改动正文内容。',
    '7. 只输出严格 JSON：{"outline":[...],"summary":"不超过200字的简体中文总结"}，不要输出 Markdown 代码块或解释文字。',
  ].join('\n');
  const user = [
    `【当前目录】\n${JSON.stringify({ outline: stripForPrompt(current.outline) }, null, 2)}`,
    `【用户调整要求】\n${requirement}`,
    '请输出调整后的完整目录 JSON。',
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
