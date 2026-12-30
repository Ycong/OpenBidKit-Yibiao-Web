// P0-4 全局事实 AI 调整：提示词构造 + 调整结果的结构校验/归一化。
//
// 对齐桌面 globalFactsAdjustmentTask.cjs：
//  - 当前全局事实整组作为输入，输出完整 {"groups":[{"id","title","content"}]}；
//  - 已有分组 id 尽量保留，缺失/重复时程序规范化并去重；
//  - 任一分组缺少标题或内容、或结果为空时在保存前抛错（不写库，天然回滚）。
import type { GlobalFactGroupState } from './store';

export interface GlobalFactsAdjustmentStats {
  beforeGroups: number;
  afterGroups: number;
  added: number;
  removed: number;
  modified: number;
}

export interface NormalizedGlobalFactsAdjustment {
  globalFacts: GlobalFactGroupState[];
  summary: string;
  stats: GlobalFactsAdjustmentStats;
}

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
    throw new Error('AI 返回的全局事实调整结果不是有效 JSON。');
  }
}

function resolveGroups(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI 返回的全局事实调整结果不是 JSON 对象。');
  }
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.groups)) return record.groups;
  if (Array.isArray(record.globalFacts)) return record.globalFacts;
  throw new Error('AI 返回的全局事实调整结果缺少 groups 数组。');
}

function resolveRawSummary(parsed: unknown): string {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
  const summary = (parsed as Record<string, unknown>).summary;
  return typeof summary === 'string' ? summary.trim().slice(0, 500) : '';
}

function normalizeGroupId(value: unknown, index: number): string {
  const id = text(value)
    .toLowerCase()
    .replace(/[^a-z0-9_\-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return id || `fact_${String(index + 1).padStart(3, '0')}`;
}

/** 校验并归一化 AI 全局事实调整结果；结构不合法时抛错（调用方不保存）。 */
export function normalizeAdjustedGlobalFacts(
  current: GlobalFactGroupState[],
  raw: unknown,
): NormalizedGlobalFactsAdjustment {
  const parsed = parseAiJson(raw);
  const rawGroups = resolveGroups(parsed);
  if (!rawGroups.length) throw new Error('调整后的全局事实不能为空。');
  const before = Array.isArray(current) ? current : [];
  const beforeById = new Map(before.map((group) => [String(group.id || ''), group]));
  const seen = new Set<string>();
  const now = new Date().toISOString();
  const normalized: GlobalFactGroupState[] = [];

  rawGroups.forEach((rawGroup, index) => {
    if (!rawGroup || typeof rawGroup !== 'object' || Array.isArray(rawGroup)) {
      throw new Error(`第 ${index + 1} 个全局事实分组格式无效。`);
    }
    const record = rawGroup as Record<string, unknown>;
    const title = text(record.title);
    const content = text(record.content);
    if (!title) throw new Error(`第 ${index + 1} 个全局事实分组缺少标题。`);
    if (!content) throw new Error(`全局事实分组「${title}」缺少内容。`);
    let id = normalizeGroupId(record.id ?? record.group_id ?? title, index);
    let suffix = 2;
    while (seen.has(id)) {
      id = `${normalizeGroupId(record.id ?? record.group_id ?? title, index)}_${suffix}`;
      suffix += 1;
    }
    seen.add(id);
    const previous = beforeById.get(id);
    const modified = !previous || text(previous.title) !== title || text(previous.content) !== content;
    normalized.push({
      id,
      title,
      content,
      updated_at: modified ? now : previous.updated_at,
    });
  });

  const afterIds = new Set(normalized.map((group) => group.id));
  const stats: GlobalFactsAdjustmentStats = {
    beforeGroups: before.length,
    afterGroups: normalized.length,
    added: normalized.filter((group) => !beforeById.has(group.id)).length,
    removed: before.filter((group) => !afterIds.has(String(group.id || ''))).length,
    modified: normalized.filter((group) => {
      const previous = beforeById.get(group.id);
      return previous && (text(previous.title) !== group.title || text(previous.content) !== group.content);
    }).length,
  };
  const summary = resolveRawSummary(parsed)
    || `全局事实调整完成：共 ${stats.afterGroups} 组（新增 ${stats.added}、删除 ${stats.removed}、修改 ${stats.modified}）。`;
  return { globalFacts: normalized, summary, stats };
}

/** 构造全局事实 AI 调整提示词。 */
export function buildGlobalFactsAdjustmentMessages(
  current: GlobalFactGroupState[],
  requirement: string,
): Array<{ role: 'system' | 'user'; content: string }> {
  const groups = (Array.isArray(current) ? current : []).map((group) => ({
    id: group.id,
    title: group.title,
    content: group.content,
  }));
  const system = [
    '你是投标文件全局事实调整助手。请基于当前全局事实，按用户调整要求输出调整后的完整全局事实分组。',
    '硬性规则：',
    '1. 只做满足要求所需的最小必要调整；未涉及的分组原样保留（id、title、content 不变）。',
    '2. 保留已有分组的 id；不得改变未涉及分组的 id。新增分组 id 可以填 null，由程序生成。',
    '3. 每个分组必须包含非空的 title 与 content；不要编造资质、业绩、人员、证书编号等未经资料或用户要求支持的事实。',
    '4. 只输出严格 JSON：{"groups":[{"id":"...","title":"...","content":"..."}],"summary":"不超过200字的简体中文总结"}，不要输出 Markdown 代码块或解释文字。',
  ].join('\n');
  const user = [
    `【当前全局事实】\n${JSON.stringify({ groups }, null, 2)}`,
    `【用户调整要求】\n${requirement}`,
    '请输出调整后的完整全局事实 JSON。',
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
