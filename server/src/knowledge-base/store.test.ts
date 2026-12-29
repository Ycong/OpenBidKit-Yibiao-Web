import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createKnowledgeBaseStore } from './store';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);

type Row = Record<string, any>;
type Where = Record<string, any> | undefined;

function matchesWhere(row: Row, where: Where): boolean {
  if (!where) return true;
  for (const [key, expected] of Object.entries(where)) {
    if (key === 'OR') {
      if (!Array.isArray(expected) || !expected.some((item) => matchesWhere(row, item))) return false;
      continue;
    }
    if (key === 'AND') {
      if (!Array.isArray(expected) || !expected.every((item) => matchesWhere(row, item))) return false;
      continue;
    }
    if (key === 'NOT') {
      if (matchesWhere(row, expected)) return false;
      continue;
    }
    const value = row[key];
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      if ('in' in expected) {
        if (!Array.isArray(expected.in) || !expected.in.includes(value)) return false;
      } else if ('not' in expected) {
        if (value === expected.not) return false;
      } else if ('contains' in expected) {
        const haystack = String(value ?? '');
        const needle = String(expected.contains ?? '');
        if (expected.mode === 'insensitive') {
          if (!haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase())) return false;
        } else if (!haystack.includes(needle)) return false;
      } else if ('equals' in expected) {
        if (value !== expected.equals) return false;
      } else {
        return false;
      }
    } else if (value !== expected) {
      return false;
    }
  }
  return true;
}

function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left ?? '').localeCompare(String(right ?? ''));
}

function sortRows(rows: Row[], orderBy: unknown): Row[] {
  if (!orderBy) return rows;
  const orders = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const order of orders) {
      if (!order || typeof order !== 'object') continue;
      const [field, direction] = Object.entries(order)[0] || [];
      if (!field) continue;
      const compared = compareValues(a[field], b[field]);
      if (compared !== 0) return direction === 'desc' ? -compared : compared;
    }
    return 0;
  });
}

function createFakePrisma() {
  const tables: Record<string, Row[]> = {
    knowledgeFolder: [],
    knowledgeImage: [],
    knowledgeDocument: [],
    knowledgeItem: [],
    knowledgeDocumentStep: [],
  };
  const primaryKeys: Record<string, string> = {
    knowledgeFolder: 'folderId',
    knowledgeImage: 'imageId',
    knowledgeDocument: 'documentId',
  };

  function model(name: string) {
    const rows = () => tables[name];
    return {
      async findMany(args: { where?: Where; orderBy?: unknown } = {}) {
        return sortRows(rows().filter((row) => matchesWhere(row, args.where)), args.orderBy).map((row) => ({ ...row }));
      },
      async findUnique(args: { where: Row }) {
        const [key, value] = Object.entries(args.where)[0] || [];
        const found = rows().find((row) => row[key] === value);
        return found ? { ...found } : null;
      },
      async create(args: { data: Row }) {
        const row = { ...args.data };
        rows().push(row);
        return { ...row };
      },
      async update(args: { where: Row; data: Row }) {
        const [key, value] = Object.entries(args.where)[0] || [];
        const index = rows().findIndex((row) => row[key] === value);
        if (index < 0) throw new Error(`${name} not found`);
        rows()[index] = { ...rows()[index], ...args.data };
        return { ...rows()[index] };
      },
      async delete(args: { where: Row }) {
        const [key, value] = Object.entries(args.where)[0] || [];
        const index = rows().findIndex((row) => row[key] === value);
        if (index < 0) throw new Error(`${name} not found`);
        const [removed] = rows().splice(index, 1);
        return { ...removed };
      },
      async deleteMany(args: { where?: Where } = {}) {
        const before = rows().length;
        tables[name] = rows().filter((row) => !matchesWhere(row, args.where));
        return { count: before - tables[name].length };
      },
      async aggregate(args: { _max?: Record<string, boolean>; where?: Where } = {}) {
        const filtered = rows().filter((row) => matchesWhere(row, args.where));
        const max: Row = {};
        for (const [field, enabled] of Object.entries(args._max || {})) {
          if (!enabled) continue;
          const values = filtered.map((row) => row[field]).filter((value) => typeof value === 'number') as number[];
          max[field] = values.length ? Math.max(...values) : null;
        }
        return { _max: max };
      },
    };
  }

  const models = Object.fromEntries(Object.keys(tables).map((name) => [name, model(name)]));
  const prisma = {
    ...models,
    async $transaction(arg: unknown) {
      if (typeof arg === 'function') return arg(prisma);
      if (Array.isArray(arg)) return Promise.all(arg);
      throw new Error('unsupported transaction');
    },
  };
  return { prisma, tables, primaryKeys };
}

function folderRow(id: string, name: string, type: 'document' | 'image', sortOrder: number): Row {
  return {
    folderId: id,
    name,
    type,
    sortOrder,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function documentRow(overrides: Row = {}): Row {
  return {
    documentId: 'doc-1',
    folderId: 'folder-doc',
    fileName: '方案.docx',
    documentDir: 'folders/folder-doc/documents/doc-1',
    sourcePath: 'folders/folder-doc/documents/doc-1/source.docx',
    markdownPath: 'folders/folder-doc/documents/doc-1/content.md',
    markdownHash: null,
    markdownChars: 0,
    sourceExtension: '.docx',
    status: 'success',
    progress: 100,
    message: '',
    error: null,
    itemCount: 0,
    blockCount: 0,
    filteredBlockCount: 0,
    candidateItemCount: 0,
    discardedBlockCount: 0,
    systemDiscardedAfterRetryCount: 0,
    lastBatchSize: null,
    parserLabel: null,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function itemRow(overrides: Row = {}): Row {
  return {
    id: 1,
    documentId: 'doc-1',
    itemId: 'item-1',
    title: '标题',
    resume: '摘要',
    content: '正文',
    sourceFile: null,
    contentChars: 0,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

let dataDir = '';
let oldDataDir: string | undefined;

before(async () => {
  oldDataDir = process.env.YIBIAO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-kb-store-test-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
});

after(async () => {
  if (oldDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = oldDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('knowledge store: 文档列表过滤图片文件夹与图片库文件夹互不可见', async () => {
  const fake = createFakePrisma();
  const store = createKnowledgeBaseStore(fake.prisma as never);
  fake.tables.knowledgeFolder.push(
    folderRow('folder-doc', '资料夹', 'document', 0),
    folderRow('folder-img', '图片夹', 'image', 1),
  );
  fake.tables.knowledgeDocument.push(documentRow());

  const index = await store.list();
  assert.deepEqual(index.folders.map((folder) => folder.id), ['folder-doc']);
  assert.equal(index.folders[0].type, 'document');
  assert.equal(index.documents.length, 1);

  const imageFolders = await store.listImageFolders();
  assert.deepEqual(imageFolders.map((folder) => folder.id), ['folder-img']);
  assert.equal(imageFolders[0].type, 'image');

  await assert.rejects(() => store.renameFolder('folder-img', 'x'), /知识库文件夹不存在/);
  await assert.rejects(() => store.deleteFolder('folder-img'), /知识库文件夹不存在/);
  await assert.rejects(() => store.listImages('folder-doc'), /图片文件夹不存在或无权访问/);
});

test('knowledge store: 图片入库/校验/标签/搜索/预览/缩略图/更新/删除全流程', async () => {
  const fake = createFakePrisma();
  const store = createKnowledgeBaseStore(fake.prisma as never);
  fake.tables.knowledgeFolder.push(
    folderRow('folder-doc', '资料夹', 'document', 0),
    folderRow('folder-img', '图片夹', 'image', 1),
  );

  await assert.rejects(
    () => store.createImage('folder-doc', { buffer: PNG, mimeType: 'image/png', fileName: 'x.png' }),
    /图片文件夹不存在或无权访问/,
  );
  await assert.rejects(
    () => store.createImage('folder-img', { buffer: JPEG, mimeType: 'image/png', fileName: 'x.png' }),
    /图片格式与内容不符/,
  );
  // 校验失败不留下文件或数据库记录
  assert.equal(fake.tables.knowledgeImage.length, 0);
  await assert.rejects(() => fs.access(path.join(dataDir, 'shared/knowledge-base/images')));

  const created = await store.createImage('folder-img', {
    buffer: PNG,
    mimeType: 'image/png',
    fileName: '施工图.png',
    name: '施工图',
    description: '现场照片',
    tags: '建筑, 现场, 建筑',
  });
  assert.match(created.id, /^kbimg-/);
  assert.equal(created.folder_id, 'folder-img');
  assert.equal(created.name, '施工图');
  assert.equal(created.file_name, '施工图.png');
  assert.equal(created.mime_type, 'image/png');
  assert.equal(created.size, PNG.length);
  assert.deepEqual(created.tags, ['建筑', '现场']);
  const storedPath = path.join(dataDir, 'shared/knowledge-base/images', created.id, 'source.png');
  assert.deepEqual(await fs.readFile(storedPath), PNG);

  const listed = await store.listImages('folder-img');
  assert.deepEqual(listed.map((image) => image.id), [created.id]);
  for (const keyword of ['施工', '现场', '建筑', '施工图.png']) {
    const found = await store.searchImages(keyword);
    assert.ok(found.some((image) => image.id === created.id), `search ${keyword}`);
  }
  assert.deepEqual(await store.searchImages('不存在的标签'), []);

  const data = await store.readImageDataUrl(created.id);
  assert.equal(data.dataUrl, `data:image/png;base64,${PNG.toString('base64')}`);
  // 未生成缩略图时回退原图
  assert.equal(await store.readImageThumbnailDataUrl(created.id), data.dataUrl);
  const thumbnail = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  await store.saveImageThumbnail(created.id, thumbnail);
  assert.equal(
    await store.readImageThumbnailDataUrl(created.id),
    `data:image/jpeg;base64,${thumbnail.toString('base64')}`,
  );
  assert.deepEqual(
    await fs.readFile(path.join(dataDir, 'shared/knowledge-base/images', created.id, 'thumb.jpg')),
    thumbnail,
  );

  const updated = await store.updateImage(created.id, {
    name: '新名称',
    description: '新描述',
    tags: ['夜景', '夜景', '施工'],
    sort_order: 7,
  });
  assert.equal(updated.name, '新名称');
  assert.equal(updated.description, '新描述');
  assert.deepEqual(updated.tags, ['夜景', '施工']);
  assert.equal(updated.sort_order, 7);
  assert.deepEqual((await store.searchImages('夜景')).map((image) => image.id), [created.id]);
  assert.deepEqual(await store.searchImages('建筑'), []);

  const removed = await store.deleteImage(created.id);
  assert.equal(removed.success, true);
  assert.equal(removed.imageId, created.id);
  assert.deepEqual(await store.listImages('folder-img'), []);
  await assert.rejects(() => fs.access(path.join(dataDir, 'shared/knowledge-base/images', created.id)));
});

test('knowledge store: 删除图片文件夹级联清理图片记录与文件，路径越界拒绝读取', async () => {
  const fake = createFakePrisma();
  const store = createKnowledgeBaseStore(fake.prisma as never);
  fake.tables.knowledgeFolder.push(folderRow('folder-img', '图片夹', 'image', 0));
  const first = await store.createImage('folder-img', { buffer: PNG, mimeType: 'image/png', fileName: 'a.png' });
  const second = await store.createImage('folder-img', { buffer: JPEG, mimeType: 'image/jpeg', fileName: 'b.jpg' });
  assert.equal(fake.tables.knowledgeImage.length, 2);

  const result = await store.deleteFolder('folder-img', 'image');
  assert.equal(result.success, true);
  assert.match(result.message, /2 张图片/);
  assert.equal(fake.tables.knowledgeImage.length, 0);
  assert.equal(fake.tables.knowledgeFolder.length, 0);
  await assert.rejects(() => fs.access(path.join(dataDir, 'shared/knowledge-base/images', first.id)));
  await assert.rejects(() => fs.access(path.join(dataDir, 'shared/knowledge-base/images', second.id)));

  fake.tables.knowledgeFolder.push(folderRow('folder-img2', '图片夹2', 'image', 1));
  fake.tables.knowledgeImage.push({
    imageId: 'evil',
    folderId: 'folder-img2',
    name: 'evil',
    description: '',
    tagsJson: '[]',
    fileName: 'evil.png',
    mimeType: 'image/png',
    size: 1,
    filePath: '../../etc/passwd',
    thumbnailPath: '',
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  await assert.rejects(() => store.readImageDataUrl('evil'), /图片文件路径不合法/);
});

test('knowledge store: 全局检索跨文件夹/文档/条目，只返回 success 文档并分页', async () => {
  const fake = createFakePrisma();
  const store = createKnowledgeBaseStore(fake.prisma as never);
  fake.tables.knowledgeFolder.push(
    folderRow('folder-a', '文件夹A', 'document', 0),
    folderRow('folder-b', '文件夹B', 'document', 1),
  );
  fake.tables.knowledgeDocument.push(
    documentRow({
      documentId: 'doc-a', folderId: 'folder-a', fileName: '施工组织.docx',
      updatedAt: '2026-02-01T00:00:00.000Z',
    }),
    documentRow({
      documentId: 'doc-b', folderId: 'folder-b', fileName: '其他.docx',
      updatedAt: '2026-03-01T00:00:00.000Z',
    }),
    documentRow({
      documentId: 'doc-error', folderId: 'folder-b', fileName: '施工失败.docx', status: 'error',
    }),
    documentRow({
      documentId: 'doc-image-folder', folderId: 'folder-img', fileName: '施工图片夹文档.docx',
    }),
  );
  fake.tables.knowledgeFolder.push(folderRow('folder-img', '图片夹', 'image', 2));
  fake.tables.knowledgeItem.push(
    itemRow({ id: 1, documentId: 'doc-a', itemId: 'a-1', title: '施工方案', resume: '摘要', content: '正文', sortOrder: 0 }),
    itemRow({ id: 2, documentId: 'doc-a', itemId: 'a-2', title: '其他', resume: '无关', content: '无关', sortOrder: 1 }),
    itemRow({ id: 3, documentId: 'doc-b', itemId: 'b-1', title: '施工工艺', resume: '无关', content: '无关', sortOrder: 0 }),
    itemRow({ id: 4, documentId: 'doc-error', itemId: 'e-1', title: '施工方案', resume: '', content: '', sortOrder: 0 }),
    itemRow({ id: 5, documentId: 'doc-image-folder', itemId: 'img-1', title: '施工方案', resume: '', content: '', sortOrder: 0 }),
  );

  const page = await store.search({ keyword: '施工', page: 1 });
  assert.equal(page.total, 3);
  assert.equal(page.pageSize, 100);
  // 同为标题命中时按文档更新时间倒序：doc-b(2026-03) 在 doc-a(2026-02) 之前
  assert.deepEqual(page.items.map((item) => item.item_id), ['b-1', 'a-1', 'a-2']);
  assert.deepEqual(page.items.map((item) => item.match_field), ['title', 'title', 'file_name']);
  assert.equal(page.items[0].folder_name, '文件夹B');
  assert.equal(page.items[1].folder_name, '文件夹A');
  assert.equal(page.items[1].file_name, '施工组织.docx');
  assert.equal(page.items[2].snippet, '施工组织.docx');
  assert.ok(!page.items.some((item) => item.document_id === 'doc-error'));
  assert.ok(!page.items.some((item) => item.document_id === 'doc-image-folder'));

  const secondPage = await store.search({ keyword: '施工', page: 2 });
  assert.equal(secondPage.total, 3);
  assert.equal(secondPage.page, 1);
  assert.deepEqual(await store.search({ keyword: '   ', page: 1 }), {
    items: [], total: 0, page: 1, pageSize: 100,
  });
});
