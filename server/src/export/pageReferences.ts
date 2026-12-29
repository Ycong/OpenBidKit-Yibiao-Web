// 页码引用（{{YBPAGE:节点ID}} / {{YBPAGE:起点ID:终点ID|text}}）的纯逻辑：
// 收集引用、建立目录索引、校验目标与范围，供导出、商务模板预检与规则表校验共用。
// 与 C# PageReferenceBuilder 的 TokenPattern 保持一致；这里只做程序侧可判定的检查，
// 不判断引用是否“合适”，也不依赖 OpenXmlHelper。

const NODE_ID_SOURCE = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/** 已保存的页码引用标记（单个节点或起止范围，|text 为文字写法）。 */
export const PAGE_REFERENCE_PATTERN = new RegExp(
  `\\{\\{YBPAGE:(${NODE_ID_SOURCE})(?::(${NODE_ID_SOURCE}))?(?:\\|text)?\\}\\}`,
  'g',
);

const PAGE_TOKEN_SOURCE = `^YBPAGE:(${NODE_ID_SOURCE})(?::(${NODE_ID_SOURCE}))?(\\|text)?$`;

/** 从文字中收集 {{YBPAGE:…}} 引用的目录节点 ID（含起止范围两端），统一转小写。 */
export function collectPageReferenceIds(text: string, ids: Set<string> = new Set()): Set<string> {
  const pattern = new RegExp(PAGE_REFERENCE_PATTERN.source, 'g');
  for (const match of String(text || '').matchAll(pattern)) {
    ids.add(match[1].toLowerCase());
    if (match[2]) ids.add(match[2].toLowerCase());
  }
  return ids;
}

/** 文字中格式合法的页码引用标记数量（含重复）。 */
export function countPageReferences(text: string): number {
  const pattern = new RegExp(PAGE_REFERENCE_PATTERN.source, 'g');
  return [...String(text || '').matchAll(pattern)].length;
}

/** 目录节点（用于页码锚点校验）。order 为目录先序顺序，用于判断起止范围方向。 */
export interface PageReferenceNode {
  id: string;
  title: string;
  order: number;
  depth: number;
  leaf: boolean;
  directory: boolean;
}

export interface PageReferenceIndex {
  nodes: Map<string, PageReferenceNode>;
  /** 目录中重复出现的节点 ID（转小写）；重复 ID 会让锚点书签重名。 */
  duplicateIds: string[];
  count: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function textOf(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

/** 按目录先序建立节点 ID 索引（不区分大小写）。 */
export function buildPageReferenceIndex(outline: unknown): PageReferenceIndex {
  const nodes = new Map<string, PageReferenceNode>();
  const duplicateIds: string[] = [];
  const duplicateSeen = new Set<string>();
  let order = 0;
  const visit = (items: unknown): void => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const record = asRecord(item);
      if (!record) continue;
      const id = textOf(record.id);
      const children = Array.isArray(record.children) ? record.children as unknown[] : [];
      const currentOrder = order;
      order += 1;
      if (id) {
        const key = id.toLowerCase();
        if (nodes.has(key)) {
          if (!duplicateSeen.has(key)) {
            duplicateSeen.add(key);
            duplicateIds.push(key);
          }
        } else {
          nodes.set(key, {
            id,
            title: textOf(record.title) || id,
            order: currentOrder,
            depth: 0,
            leaf: children.length === 0,
            directory: textOf(record.contentMode ?? record.content_mode) === 'directory-generate',
          });
        }
      }
      visit(children);
    }
  };
  visit(outline);
  return { nodes, duplicateIds, count: nodes.size };
}

export interface PageReferenceValidationIssue {
  severity: 'error';
  code: string;
  message: string;
  path?: string;
  fieldId?: string;
  targetId?: string;
}

export interface ValidatePageReferenceOptions {
  path?: string;
  fieldId?: string;
  label?: string;
}

/**
 * 校验一段文字中的页码引用：
 *  - 只认识 {{YBPAGE:节点ID}} / {{YBPAGE:起点ID:终点ID}} / {{YBPAGE:…|text}}；
 *  - 节点必须存在于当前目录，且不能指向目录生成小节；
 *  - 起止范围必须按目录先后顺序（起点不晚于终点）。
 * 返回的问题带 code / targetId，由调用方加位置前缀。
 */
export function validatePageReferenceText(
  text: unknown,
  index: PageReferenceIndex,
  options: ValidatePageReferenceOptions = {},
): PageReferenceValidationIssue[] {
  const source = String(text ?? '');
  const issues: PageReferenceValidationIssue[] = [];
  const prefix = options.label ? `${options.label}：` : '';
  const base = { severity: 'error' as const, ...(options.path ? { path: options.path } : {}), ...(options.fieldId ? { fieldId: options.fieldId } : {}) };
  const tokenPattern = /\{\{([^{}]*)\}\}/g;
  for (const match of source.matchAll(tokenPattern)) {
    const token = match[0];
    const body = match[1] ?? '';
    if (!body.startsWith('YBPAGE:')) {
      issues.push({
        ...base,
        code: 'page_ref_unrecognized',
        message: `${prefix}含有无法识别的 ${token}，页码引用只能写 {{YBPAGE:节点ID}} 或 {{YBPAGE:节点ID|text}}`,
      });
      continue;
    }
    const parsed = new RegExp(PAGE_TOKEN_SOURCE).exec(body);
    if (!parsed) {
      issues.push({
        ...base,
        code: 'page_ref_invalid',
        message: `${prefix}页码引用 ${token} 格式无效，节点 ID 必须是标准 UUID，可写成 {{YBPAGE:节点ID}}、{{YBPAGE:节点ID|text}} 或 {{YBPAGE:起点ID:终点ID|text}}`,
      });
      continue;
    }
    const startId = parsed[1].toLowerCase();
    const endId = parsed[2]?.toLowerCase();
    const start = index.nodes.get(startId);
    const end = endId ? index.nodes.get(endId) : start;
    if (!start) {
      issues.push({
        ...base,
        code: 'page_ref_unknown_target',
        targetId: startId,
        message: `${prefix}页码引用 ${token} 指向的目录节点不存在：${parsed[1]}`,
      });
    } else if (start.directory) {
      issues.push({
        ...base,
        code: 'page_ref_directory_target',
        targetId: startId,
        message: `${prefix}页码引用 ${token} 指向投标文件目录，请改为指向响应该项的小节`,
      });
    }
    if (endId && !end) {
      issues.push({
        ...base,
        code: 'page_ref_unknown_target',
        targetId: endId,
        message: `${prefix}页码引用 ${token} 指向的目录节点不存在：${parsed[2]}`,
      });
    } else if (endId && end && end.directory) {
      issues.push({
        ...base,
        code: 'page_ref_directory_target',
        targetId: endId,
        message: `${prefix}页码引用 ${token} 指向投标文件目录，请改为指向响应该项的小节`,
      });
    }
    if (start && end && !start.directory && !end.directory && start.order > end.order) {
      issues.push({
        ...base,
        code: 'page_ref_range_reversed',
        message: `${prefix}页码引用 ${token} 的起止顺序与目录顺序相反，请把起点写在终点前`,
      });
    }
  }
  // 未闭合或多余的 {{YBPAGE/{{页码 片段（正常标记已被上面消费）。
  const remainder = source.replace(tokenPattern, '');
  if (/\{\{\s*(?:YBPAGE|页码)/.test(remainder)) {
    issues.push({
      ...base,
      code: 'page_ref_unclosed',
      message: `${prefix}存在未正确闭合的页码引用标记，请写成 {{YBPAGE:节点ID}} 或 {{YBPAGE:节点ID|text}}`,
    });
  }
  return issues;
}
