// 知识库全局检索纯逻辑（移植自桌面 knowledgeBaseStore.search）。
// 桌面在 SQLite 中用 lower()+instr() 做大小写不敏感包含匹配，并按
// title > resume > content > file_name 的命中字段优先级、文档更新时间倒序、
// 条目 sort_order / id 升序排序；这里把同样的规则抽成可单测的纯函数，
// 服务端只负责按关键词缩小候选集。

export const KNOWLEDGE_SEARCH_PAGE_SIZE = 100;

export type KnowledgeSearchMatchField = 'file_name' | 'title' | 'resume' | 'content';

export interface KnowledgeSearchRequest {
  keyword?: unknown;
  page?: unknown;
}

export interface KnowledgeSearchRow {
  documentId: string;
  folderId: string;
  folderName: string;
  fileName: string;
  itemId: string;
  title: string;
  resume: string;
  content: string;
  documentUpdatedAt: string;
  itemSortOrder: number;
  itemRowId: number;
}

export interface KnowledgeSearchResult {
  document_id: string;
  folder_id: string;
  folder_name: string;
  file_name: string;
  item_id: string;
  title: string;
  resume: string;
  snippet: string;
  match_field: KnowledgeSearchMatchField;
}

export interface KnowledgeSearchPage {
  items: KnowledgeSearchResult[];
  total: number;
  page: number;
  pageSize: number;
}

export function normalizeSearchKeyword(value: unknown): string {
  return String(value ?? '').trim();
}

export function normalizeSearchPage(value: unknown): number {
  const page = Number(value);
  return Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
}

function includesKeyword(value: unknown, lowerKeyword: string): boolean {
  if (!lowerKeyword) return false;
  return String(value ?? '').toLocaleLowerCase().includes(lowerKeyword);
}

export function resolveSearchMatchField(row: KnowledgeSearchRow, keyword: string): KnowledgeSearchMatchField {
  const lowerKeyword = normalizeSearchKeyword(keyword).toLocaleLowerCase();
  if (lowerKeyword) {
    if (includesKeyword(row.title, lowerKeyword)) return 'title';
    if (includesKeyword(row.resume, lowerKeyword)) return 'resume';
    if (includesKeyword(row.content, lowerKeyword)) return 'content';
  }
  return 'file_name';
}

export function createSearchSnippet(value: unknown, keyword: string, maxLength = 180): string {
  const normalizedKeyword = normalizeSearchKeyword(keyword);
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const lowerKeyword = normalizedKeyword.toLocaleLowerCase();
  const matchIndex = lowerKeyword ? text.toLocaleLowerCase().indexOf(lowerKeyword) : -1;
  if (matchIndex < 0) return text.slice(0, maxLength);
  const contextLength = maxLength;
  const start = Math.max(0, matchIndex - Math.floor((contextLength - normalizedKeyword.length) / 2));
  const end = Math.min(text.length, start + contextLength);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

function rankOf(field: KnowledgeSearchMatchField): number {
  switch (field) {
    case 'title': return 0;
    case 'resume': return 1;
    case 'content': return 2;
    case 'file_name': return 3;
    default: return 4;
  }
}

function snippetSource(row: KnowledgeSearchRow, field: KnowledgeSearchMatchField): string {
  switch (field) {
    case 'title': return row.title;
    case 'resume': return row.resume;
    case 'content': return row.content;
    default: return row.fileName;
  }
}

function compareTextDesc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

/**
 * 对候选行做命中字段判定、稳定排序、分页与摘要生成。
 * 分页规则与桌面一致：请求页超过最大页时回落到最后一页，第 1 页为最小页；
 * total=0 时返回 page=1 的空结果。
 */
export function searchKnowledgeRows(
  rows: KnowledgeSearchRow[],
  request: KnowledgeSearchRequest,
  pageSize = KNOWLEDGE_SEARCH_PAGE_SIZE,
): KnowledgeSearchPage {
  const keyword = normalizeSearchKeyword(request?.keyword);
  const safePageSize = Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : KNOWLEDGE_SEARCH_PAGE_SIZE;
  if (!keyword) {
    return { items: [], total: 0, page: 1, pageSize: safePageSize };
  }
  const lowerKeyword = keyword.toLocaleLowerCase();
  const ranked = rows
    .map((row) => ({ row, field: resolveSearchMatchField(row, keyword) }))
    .filter(({ row, field }) => field !== 'file_name' || includesKeyword(row.fileName, lowerKeyword))
    .sort((left, right) => (
      rankOf(left.field) - rankOf(right.field)
      || compareTextDesc(left.row.documentUpdatedAt, right.row.documentUpdatedAt)
      || left.row.itemSortOrder - right.row.itemSortOrder
      || left.row.itemRowId - right.row.itemRowId
      || left.row.itemId.localeCompare(right.row.itemId)
    ));

  const total = ranked.length;
  const maxPage = Math.max(1, Math.ceil(total / safePageSize));
  const currentPage = Math.min(normalizeSearchPage(request?.page), maxPage);
  const offset = (currentPage - 1) * safePageSize;
  const items = ranked.slice(offset, offset + safePageSize).map(({ row, field }) => ({
    document_id: row.documentId,
    folder_id: row.folderId,
    folder_name: row.folderName,
    file_name: row.fileName,
    item_id: row.itemId,
    title: row.title,
    resume: row.resume,
    snippet: createSearchSnippet(snippetSource(row, field), keyword),
    match_field: field,
  }));
  return { items, total, page: currentPage, pageSize: safePageSize };
}
