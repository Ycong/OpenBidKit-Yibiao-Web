import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';
import { extractAppendixSpecs, type AppendixSpecs } from './appendixSpecs';
import { MARKDOWN_STRUCTURE_FILE } from './outlineNodeClassification';

function makeDocx(filePath: string): void {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
<w:p><w:r><w:t>附表一 拟投入本工程的主要施工设备表</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>序号</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>设备名称</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>挖掘机</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>装载机</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>合计</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>3</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:sdt><w:sdtContent><w:p><w:r><w:t>表底注释：按实际投入填写</w:t></w:r></w:p></w:sdtContent></w:sdt>
</w:body></w:document>`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const zip = new AdmZip();
  zip.addFile('word/document.xml', Buffer.from(xml, 'utf8'));
  fs.writeFileSync(filePath, zip.toBuffer());
}

test('appendixSpecs：从 Word 原件按块区间提取工程附表、二维表格与合并单元格', () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-appendix-'));
  try {
    const docxKey = 'technical-plan/tender-originals/a.docx';
    makeDocx(path.join(workspaceDir, docxKey));
    const tenderStructure = {
      files: [],
      units: new Map([
        [docxKey, { kind: 'blocks', min: 0, end: 3, entries: [] }],
        ['technical-plan/tender-originals/b.docx', { kind: 'blocks', min: 0, end: 1, entries: [] }],
      ]),
      multipleSources: true,
    };
    const outline = [
      {
        id: 'chapter',
        title: '施工组织设计',
        contentMode: 'ai-generate',
        children: [
          { id: 'app-1', title: '设备表', content_mode: 'engineering-appendix', source: { start: 0, end: 3, source: docxKey } },
          { id: 'body-1', title: '正文', content_mode: 'ai-generate', source: { start: 0, end: 1, source: docxKey } },
          { id: 'no-source', title: '无来源附表', content_mode: 'engineering-appendix' },
        ],
      },
    ] as unknown as unknown[];

    const specs = extractAppendixSpecs(outline, tenderStructure as never, workspaceDir);
    assert.deepEqual(Object.keys(specs), ['app-1']);
    const spec = specs['app-1'];
    assert.equal(spec.node_id, 'app-1');
    assert.equal(spec.original_title, '附表一 拟投入本工程的主要施工设备表');
    assert.match(spec.raw_text, /表底注释：按实际投入填写/);
    assert.equal(spec.tables_2d.length, 1);
    const table = spec.tables_2d[0];
    assert.equal(table.logical_col_count, 3);
    assert.equal(table.header_row_count, 1);
    assert.equal(table.has_total_row, true);
    assert.deepEqual(table.rows[0].map((cell) => cell.text), ['序号', '设备名称']);
    assert.equal(table.rows[0][0].colspan, 1);
    assert.equal(table.rows[0][1].colspan, 2);
    assert.equal(table.rows[1].length, 3);
    assert.equal(table.rows[1][0].rowspan, 2);
    assert.deepEqual(table.rows[2].map((cell) => cell.text), ['装载机', '1']);
    assert.deepEqual(table.rows[3].map((cell) => cell.text), ['合计', '3']);
    assert.equal(table.rows[3][1].colspan, 2);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('appendixSpecs：从带行号 Markdown 按行号切片提取管道表格与表外说明', () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-appendix-md-'));
  try {
    const content = [
      'L000001 | 附表二 劳动力计划表',
      'L000002 | | 工种 | 人数 |',
      'L000003 | | --- | --- |',
      'L000004 | | 电工 | 2 |',
      'L000005 | | 合计 | 2 |',
      'L000006 | 表底说明：按施工阶段配置',
    ].join('\n');
    const tenderStructure = {
      files: [{ path: MARKDOWN_STRUCTURE_FILE, content }],
      units: new Map([[MARKDOWN_STRUCTURE_FILE, { kind: 'lines', min: 1, end: 7, entries: [] }]]),
      multipleSources: false,
    };
    const outline = [
      { id: 'app-md', title: '劳动力计划表', content_mode: 'engineering-appendix', source: { start: 1, end: 7 } },
    ];
    const specs = extractAppendixSpecs(outline, tenderStructure as never, workspaceDir);
    const spec = specs['app-md'];
    assert.ok(spec);
    assert.equal(spec.original_title, '附表二 劳动力计划表');
    assert.equal(spec.raw_text, '附表二 劳动力计划表\n表底说明：按施工阶段配置');
    assert.equal(spec.tables_2d.length, 1);
    const table = spec.tables_2d[0];
    assert.equal(table.logical_col_count, 2);
    assert.equal(table.header_row_count, 1);
    assert.equal(table.has_total_row, true);
    assert.deepEqual(table.rows[0].map((cell) => cell.text), ['工种', '人数']);
    assert.deepEqual(table.rows[1].map((cell) => cell.text), ['电工', '2']);
    assert.deepEqual(table.rows[2].map((cell) => cell.text), ['合计', '2']);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('appendixSpecs：无工程附表或无来源结构时返回空对象', () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-appendix-empty-'));
  try {
    assert.deepEqual(extractAppendixSpecs([], null, workspaceDir), {});
    assert.deepEqual(extractAppendixSpecs([{ id: 'other', content_mode: 'ai-generate' }], { files: [], units: new Map(), multipleSources: false } as never, workspaceDir), {});
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('appendixSpecs：store 原子写入、读取并按节点合并', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-appendix-store-'));
  const previousDataDir = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const { createTechnicalPlanStore } = await import('./store');
    const store = createTechnicalPlanStore({} as never);
    const projectId = 987654;
    const first: AppendixSpecs = {
      'node-1': { node_id: 'node-1', original_title: '设备表', raw_text: '说明', tables_2d: [] },
    };
    assert.deepEqual(await store.readAppendixSpecs(projectId), {});
    await store.writeAppendixSpecs(projectId, first);
    assert.deepEqual(await store.readAppendixSpecs(projectId), first);
    await store.writeAppendixSpecs(projectId, {
      ...(await store.readAppendixSpecs(projectId)),
      'node-2': { node_id: 'node-2', original_title: '劳动力表', raw_text: '', tables_2d: [] },
    });
    const merged = await store.readAppendixSpecs(projectId);
    assert.deepEqual(Object.keys(merged).sort(), ['node-1', 'node-2']);
    await store.clearAppendixSpecs(projectId);
    assert.deepEqual(await store.readAppendixSpecs(projectId), {});
  } finally {
    if (previousDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previousDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
