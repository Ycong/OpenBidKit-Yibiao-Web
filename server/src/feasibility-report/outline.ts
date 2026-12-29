// 可研目录纯逻辑（移植自桌面 feasibilityOutlineTask.cjs 的规范化与 ID 分配）。
import type { FeasibilityOutlineData, FeasibilityOutlineItem } from './types';

const TITLE_PREFIX_PATTERN = /^第?[一二三四五六七八九十百零〇\d.、\s]+[章节篇]?\s*/;

export type OutlineInput = Partial<Omit<FeasibilityOutlineItem, 'children'>> & { children?: OutlineInput[] };

export function trimToThreeLevels(items: unknown[] = [], level = 1): FeasibilityOutlineItem[] {
  return (items || []).map((raw) => {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (level >= 3 || !Array.isArray(item.children) || !item.children.length) {
      const leaf: FeasibilityOutlineItem = {
        ...(item as unknown as FeasibilityOutlineItem),
        id: '',
        title: String(item.title || '未命名章节'),
        description: String(item.description || ''),
      };
      delete leaf.children;
      return leaf;
    }
    return {
      ...item,
      id: String(item.id || ''),
      title: String(item.title || '未命名章节'),
      description: String(item.description || ''),
      children: trimToThreeLevels(item.children as unknown[], level + 1),
    } as FeasibilityOutlineItem;
  });
}

export function assignOutlineIds(items: OutlineInput[] = [], prefix = ''): FeasibilityOutlineItem[] {
  return (items || []).map((item, index) => {
    const id = prefix ? `${prefix}.${index + 1}` : `${index + 1}`;
    const children = item.children?.length ? assignOutlineIds(item.children, id) : undefined;
    const knowledgeItemIds = Array.isArray(item.knowledge_item_ids)
      ? [...new Set(item.knowledge_item_ids.map((value) => String(value || '').trim()).filter(Boolean))]
      : [];
    return {
      id,
      title: String(item.title || '未命名章节').trim() || '未命名章节',
      description: String(item.description || '').trim(),
      ...(!children && knowledgeItemIds.length ? { knowledge_item_ids: knowledgeItemIds } : {}),
      ...(String(item.content || '') ? { content: String(item.content) } : {}),
      ...(children ? { children } : {}),
    };
  }).slice(0, prefix ? 20 : 16);
}

function normalizeOutline(items: unknown[], allowedKnowledgeIds: Set<string>, level = 1): FeasibilityOutlineItem[] {
  if (!Array.isArray(items) || level > 3) return [];
  return items.map((raw) => {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const title = String(item.title || '').replace(TITLE_PREFIX_PATTERN, '').trim();
    const children = normalizeOutline(Array.isArray(item.children) ? item.children : [], allowedKnowledgeIds, level + 1);
    const knowledgeItemIds = !children.length && Array.isArray(item.knowledge_item_ids)
      ? [...new Set((item.knowledge_item_ids as unknown[]).map((value) => String(value || '').trim()).filter((value) => allowedKnowledgeIds.has(value)))]
      : [];
    return {
      id: '',
      title: title || '未命名章节',
      description: String(item.description || '').trim(),
      ...(knowledgeItemIds.length ? { knowledge_item_ids: knowledgeItemIds } : {}),
      ...(children.length ? { children } : {}),
    };
  }).filter((item) => (item.title && item.title !== '未命名章节') || item.description || item.children?.length);
}

export function finalizeOutline(raw: unknown, allowedKnowledgeIds: Set<string> = new Set()): FeasibilityOutlineItem[] {
  const outline = assignOutlineIds(trimToThreeLevels(normalizeOutline(Array.isArray(raw) ? raw : [], allowedKnowledgeIds)));
  if (!outline.length) throw new Error('模型未返回可用目录');
  return outline;
}

export function collectLeaves(items: FeasibilityOutlineItem[] = [], trail: string[] = [], leaves: Array<FeasibilityOutlineItem & { trail: string[] }> = []) {
  for (const item of items || []) {
    const nextTrail = [...trail, item.title];
    if (item.children?.length) {
      collectLeaves(item.children, nextTrail, leaves);
    } else {
      leaves.push({ ...item, trail: nextTrail });
    }
  }
  return leaves;
}

export function clearOutlineContent(items: FeasibilityOutlineItem[] = []): FeasibilityOutlineItem[] {
  return (items || []).map((item) => ({
    ...item,
    content: '',
    children: item.children?.length ? clearOutlineContent(item.children) : item.children,
  }));
}

export function replaceLeafContent(items: FeasibilityOutlineItem[] = [], nodeId: string, content: string): FeasibilityOutlineItem[] {
  return (items || []).map((item) => {
    if (item.id === nodeId) return { ...item, content };
    if (!item.children?.length) return item;
    return { ...item, children: replaceLeafContent(item.children, nodeId, content) };
  });
}

/** 把任意对象规范为可存储的目录数据；目录为空时返回 null。 */
export function normalizeOutlineData(raw: unknown): FeasibilityOutlineData | null {
  const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!source || !Array.isArray(source.outline) || !source.outline.length) return null;
  const outline = assignOutlineIds(trimToThreeLevels(source.outline as unknown[]));
  if (!outline.length) return null;
  return {
    outline,
    ...(source.project_name ? { project_name: String(source.project_name) } : {}),
    ...(source.project_overview ? { project_overview: String(source.project_overview) } : {}),
  };
}

/** 构建给调整任务/提示词使用的精简目录（保留 id、标题、重点、知识库引用）。 */
export function buildOutlineForPrompt(outlineData: FeasibilityOutlineData | null): unknown {
  const strip = (items: FeasibilityOutlineItem[] = []): unknown[] => items.map((item) => {
    const hasChildren = Array.isArray(item.children) && item.children.length > 0;
    const knowledgeItemIds = Array.isArray(item.knowledge_item_ids)
      ? item.knowledge_item_ids.map((value) => String(value || '').trim()).filter(Boolean)
      : [];
    return {
      id: item.id,
      title: item.title,
      description: item.description,
      ...(!hasChildren && knowledgeItemIds.length ? { knowledge_item_ids: knowledgeItemIds } : {}),
      ...(hasChildren ? { children: strip(item.children) } : {}),
    };
  });
  return { outline: strip(outlineData?.outline || []) };
}
