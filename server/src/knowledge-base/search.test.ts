import assert from 'node:assert/strict';
import test from 'node:test';
import {
  KNOWLEDGE_SEARCH_PAGE_SIZE,
  createSearchSnippet,
  normalizeSearchKeyword,
  resolveSearchMatchField,
  searchKnowledgeRows,
  type KnowledgeSearchRow,
} from './search';

function row(overrides: Partial<KnowledgeSearchRow> = {}): KnowledgeSearchRow {
  return {
    documentId: 'doc-1',
    folderId: 'folder-1',
    folderName: '安全资料',
    fileName: '资料.docx',
    itemId: 'item-1',
    title: '标题',
    resume: '摘要',
    content: '正文',
    documentUpdatedAt: '2026-01-01T00:00:00.000Z',
    itemSortOrder: 0,
    itemRowId: 1,
    ...overrides,
  };
}

test('search: 跨文件夹按标题/摘要/正文/文件名匹配并生成结果字段', () => {
  const rows = [
    row({
      documentId: 'doc-title', folderId: 'folder-a', folderName: '文件夹A', fileName: 'title.docx',
      itemId: 'i-title', title: '安全施工方案', resume: '无关', content: '无关',
    }),
    row({
      documentId: 'doc-resume', folderId: 'folder-b', folderName: '文件夹B', fileName: 'resume.docx',
      itemId: 'i-resume', title: '其他地方', resume: '包含安全施工方案的要求', content: '无关',
    }),
    row({
      documentId: 'doc-content', folderId: 'folder-c', folderName: '文件夹C', fileName: 'content.docx',
      itemId: 'i-content', title: '其他地方', resume: '无关', content: '正文里出现安全施工方案',
    }),
    row({
      documentId: 'doc-file', folderId: 'folder-d', folderName: '文件夹D', fileName: '安全施工方案.docx',
      itemId: 'i-file', title: '无', resume: '无', content: '无',
    }),
    row({
      documentId: 'doc-none', folderId: 'folder-e', folderName: '文件夹E', fileName: 'other.docx',
      itemId: 'i-none', title: '无', resume: '无', content: '无',
    }),
  ];

  const page = searchKnowledgeRows(rows, { keyword: '安全施工', page: 1 });
  assert.equal(page.total, 4);
  assert.equal(page.pageSize, KNOWLEDGE_SEARCH_PAGE_SIZE);
  assert.deepEqual(page.items.map((item) => item.match_field), ['title', 'resume', 'content', 'file_name']);
  assert.deepEqual(page.items.map((item) => item.item_id), ['i-title', 'i-resume', 'i-content', 'i-file']);
  assert.deepEqual(page.items[0], {
    document_id: 'doc-title',
    folder_id: 'folder-a',
    folder_name: '文件夹A',
    file_name: 'title.docx',
    item_id: 'i-title',
    title: '安全施工方案',
    resume: '无关',
    snippet: '安全施工方案',
    match_field: 'title',
  });
});

test('search: 同优先级按文档更新时间倒序、条目顺序与行号升序稳定排序', () => {
  const rows = [
    row({ documentId: 'd-old', itemId: 'old', title: '关键词', documentUpdatedAt: '2026-01-01T00:00:00.000Z', itemRowId: 3 }),
    row({ documentId: 'd-new', itemId: 'new', title: '关键词', documentUpdatedAt: '2026-03-01T00:00:00.000Z', itemRowId: 9 }),
    row({ documentId: 'd-same', itemId: 'b', title: '关键词', documentUpdatedAt: '2026-02-01T00:00:00.000Z', itemSortOrder: 1, itemRowId: 5 }),
    row({ documentId: 'd-same', itemId: 'a', title: '关键词', documentUpdatedAt: '2026-02-01T00:00:00.000Z', itemSortOrder: 0, itemRowId: 8 }),
    row({ documentId: 'd-same', itemId: 'c', title: '关键词', documentUpdatedAt: '2026-02-01T00:00:00.000Z', itemSortOrder: 0, itemRowId: 4 }),
  ];
  const page = searchKnowledgeRows(rows, { keyword: '关键词', page: 1 });
  assert.deepEqual(page.items.map((item) => item.item_id), ['new', 'c', 'a', 'b', 'old']);
});

test('search: 默认每页 100 条，超出末页回落到末页，page<1 按第 1 页', () => {
  const rows = Array.from({ length: 235 }, (_, index) => row({
    documentId: 'doc',
    itemId: `item-${String(index).padStart(3, '0')}`,
    title: '测试关键词',
    itemRowId: index + 1,
  }));
  const first = searchKnowledgeRows(rows, { keyword: '测试关键词', page: 1 });
  assert.equal(first.total, 235);
  assert.equal(first.items.length, 100);
  assert.equal(first.items[0].item_id, 'item-000');
  assert.equal(first.items[99].item_id, 'item-099');

  const third = searchKnowledgeRows(rows, { keyword: '测试关键词', page: 3 });
  assert.equal(third.page, 3);
  assert.equal(third.items.length, 35);
  assert.equal(third.items[0].item_id, 'item-200');

  const overflow = searchKnowledgeRows(rows, { keyword: '测试关键词', page: 99 });
  assert.equal(overflow.page, 3);
  assert.equal(overflow.items.length, 35);

  const low = searchKnowledgeRows(rows, { keyword: '测试关键词', page: 0 });
  assert.equal(low.page, 1);
  const nan = searchKnowledgeRows(rows, { keyword: '测试关键词', page: 'abc' });
  assert.equal(nan.page, 1);
});

test('search: 空关键词返回空结果，自定义 pageSize 可生效', () => {
  const rows = [row({ title: '测试' })];
  assert.deepEqual(searchKnowledgeRows(rows, { keyword: '   ', page: 1 }), {
    items: [], total: 0, page: 1, pageSize: KNOWLEDGE_SEARCH_PAGE_SIZE,
  });
  const page = searchKnowledgeRows(rows, { keyword: '测试', page: 2 }, 1);
  assert.equal(page.pageSize, 1);
  assert.equal(page.page, 1);
  assert.equal(page.total, 1);
});

test('search: 摘要围绕命中位置截取、折叠空白并保留省略号', () => {
  const long = `${'前'.repeat(100)}  关键词  ${'后'.repeat(100)}`;
  const snippet = createSearchSnippet(long, '关键词', 40);
  assert.match(snippet, /^…/);
  assert.match(snippet, /…$/);
  assert.match(snippet, /关键词/);
  assert.ok(!snippet.includes('\n'));
  assert.ok(snippet.length <= 42);
  assert.equal(createSearchSnippet('  abc   def  ', 'DEF'), 'abc def');
  assert.equal(createSearchSnippet('', 'x'), '');
});

test('search: 关键词规范化和命中字段判定', () => {
  assert.equal(normalizeSearchKeyword('  方案  '), '方案');
  const matched = row({ title: '标题命中', resume: '摘要命中', content: '正文命中', fileName: '文件命中.docx' });
  assert.equal(resolveSearchMatchField(matched, '命中'), 'title');
  assert.equal(resolveSearchMatchField({ ...matched, title: '无' }, '命中'), 'resume');
  assert.equal(resolveSearchMatchField({ ...matched, title: '无', resume: '无' }, '命中'), 'content');
  assert.equal(resolveSearchMatchField({ ...matched, title: '无', resume: '无', content: '无' }, '命中'), 'file_name');
});
