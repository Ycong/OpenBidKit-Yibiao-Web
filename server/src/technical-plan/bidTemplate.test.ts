import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  buildTemplateFieldSelections,
  createBidTemplateService,
  collectTemplateOutlineLeaves,
  deriveTemplateFieldName,
  locateChaptersInBlocks,
  type BidTemplateOutlineLeaf,
} from './bidTemplate';
import type { ListBlocksSource, OpenXmlHelperService, TemplateLayoutFile } from '../openxml/service';

// 1×1 透明 PNG（68 字节），附件上传校验要求真实图片头与尺寸。
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII=',
  'base64',
);

function paragraph(index: number, text: string, heading = false, outlineLevel = 0): ListBlocksSource['blocks'][number] {
  return { index, kind: 'paragraph', heading, outline_level: outlineLevel, empty: false, text };
}

const sources: ListBlocksSource[] = [
  {
    path: 'technical-plan/tender-originals/tender-01.docx',
    blocks: [
      paragraph(0, '第一章 投标函', true, 1),
      paragraph(1, '致：采购人'),
      paragraph(2, '第二章 资格证明文件', true, 1),
      paragraph(3, '（一）营业执照'),
      paragraph(4, '（二）授权委托书'),
      paragraph(5, '第三章 技术方案', true, 1),
      paragraph(6, '3.1 总体设计'),
      paragraph(7, '3.2 实施计划'),
      paragraph(8, '第四章 已标价工程量清单', true, 1),
      paragraph(9, '工程量清单表'),
    ],
  },
];

const leaves: BidTemplateOutlineLeaf[] = [
  { id: '1', title: '投标函', contentMode: 'bid-letter' },
  { id: '2', title: '资格证明文件', contentMode: 'template-fill' },
  { id: '4', title: '已标价工程量清单', contentMode: 'priced-boq' },
  { id: '5', title: '不存在的章节', contentMode: 'template-fill' },
];

test('locateChaptersInBlocks: 按标题匹配定位块区间并止于下一个同级标题', () => {
  const { chapters, warnings } = locateChaptersInBlocks(leaves, sources);
  assert.equal(chapters.length, 3);
  assert.deepEqual(chapters[0], {
    id: '1',
    title: '投标函',
    source: 'technical-plan/tender-originals/tender-01.docx',
    startBlock: 0,
    endBlock: 2,
    auto_fill: true,
    content_mode: 'bid-letter',
  });
  assert.deepEqual(chapters[1], {
    id: '2',
    title: '资格证明文件',
    source: 'technical-plan/tender-originals/tender-01.docx',
    startBlock: 2,
    endBlock: 5,
    auto_fill: true,
    content_mode: 'template-fill',
  });
  assert.equal(chapters[2].startBlock, 8);
  assert.equal(chapters[2].endBlock, 10);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /不存在的章节/);
});

test('locateChaptersInBlocks: rule-page 章节带 rule_page 标记', () => {
  const { chapters } = locateChaptersInBlocks([
    { id: '9', title: '评分页码检索表', contentMode: 'rule-page' },
  ], [{
    path: 'a.docx',
    blocks: [
      paragraph(0, '评分页码检索表', true, 1),
      paragraph(1, '表格内容'),
    ],
  }]);
  assert.equal(chapters.length, 1);
  assert.equal(chapters[0].rule_page, true);
  assert.equal(chapters[0].auto_fill, true);
  assert.equal(chapters[0].content_mode, 'rule-page');
});

test('locateChaptersInBlocks: 优先按 v2 source 的块区间定位，无效区间回退标题并告警', () => {
  const located = locateChaptersInBlocks([
    {
      id: 'stable-source',
      title: '资格证明文件',
      contentMode: 'template-fill',
      source: { start: 2, end: 5 },
    },
    {
      id: 'invalid-source',
      title: '投标函',
      contentMode: 'bid-letter',
      source: { start: 80, end: 90 },
    },
  ], sources);
  assert.equal(located.chapters.length, 2);
  assert.equal(located.chapters[0].id, 'stable-source');
  assert.equal(located.chapters[0].startBlock, 2);
  assert.equal(located.chapters[0].endBlock, 5);
  assert.equal(located.chapters[0].source, 'technical-plan/tender-originals/tender-01.docx');
  assert.equal(located.chapters[1].id, 'invalid-source');
  assert.equal(located.chapters[1].startBlock, 0);
  assert.ok(located.warnings.some((warning) => /source 区间.*无效.*回退标题定位/.test(warning)));
});

test('locateChaptersInBlocks: 同一起点重复命中时后者跳过并告警', () => {
  const { chapters, warnings } = locateChaptersInBlocks([
    { id: '1', title: '投标函', contentMode: 'bid-letter' },
    { id: '2', title: '投标函', contentMode: 'bid-letter' },
  ], sources);
  assert.equal(chapters.length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /命中同一原文位置/);
});

test('locateChaptersInBlocks: 同级区间止于下一个已定位章节起点', () => {
  const { chapters } = locateChaptersInBlocks([
    { id: '1', title: '技术方案', contentMode: 'template-fill' },
    { id: '2', title: '总体设计', contentMode: 'template-fill' },
  ], [{
    path: 'a.docx',
    blocks: [
      paragraph(0, '技术方案', false),
      paragraph(1, '总体设计', false),
      paragraph(2, '实施计划', false),
    ],
  }]);
  assert.equal(chapters[0].startBlock, 0);
  assert.equal(chapters[0].endBlock, 1);
  assert.equal(chapters[1].startBlock, 1);
  assert.equal(chapters[1].endBlock, 3);
});

test('collectTemplateOutlineLeaves: 过滤目录生成与非抽取类叶子，仅保留商务模板叶子', () => {
  const outline = [
    {
      id: '1', title: '商务部分', children: [
        { id: '1.1', title: '投标函', contentMode: 'bid-letter' },
        { id: '1.2', title: '目录', contentMode: 'directory-generate' },
        { id: '1.3', title: '技术方案', contentMode: 'ai-generate' },
        { id: '1.4', title: '分项报价表', contentMode: 'itemized-pricing' },
      ],
    },
    { id: '2', title: '无 contentMode 叶子' },
  ];
  const leaves = collectTemplateOutlineLeaves(outline);
  assert.deepEqual(leaves.map((leaf) => leaf.id), ['1.1', '1.4']);
});

test('deriveTemplateFieldName: 优先 suggested_name，其次上下文原句，最后兜底编号', () => {
  assert.equal(deriveTemplateFieldName({ suggested_name: ' 投标人名称：' }, 0), '投标人名称');
  assert.equal(deriveTemplateFieldName({ context: '法定代表人：【▢】签字' }, 1), '法定代表人');
  assert.equal(deriveTemplateFieldName({ context: '【▢】' }, 2), '字段3');
});

test('buildTemplateFieldSelections: 字段候选归类为字段，位置/格式候选忽略，重名去重', () => {
  const chapters = [
    { id: '2', title: '资格证明文件', auto_fill: true, start_block: 0, end_block: 5 },
    { id: '1', title: '投标函', auto_fill: false, start_block: 5, end_block: 8 },
  ];
  const result = buildTemplateFieldSelections([
    { candidate_id: 'c1', kind: 'text-placeholder', suggested_name: '投标人名称', chapter_id: '2' },
    { candidate_id: 'c2', kind: 'checkbox-group', suggested_name: '投标人名称', chapter_id: '2', options: ['独立法人', '联合体'] },
    { candidate_id: 'c3', kind: 'after-label', context: '法定代表人：【▢】', chapter_id: '1' },
    { candidate_id: 'c4', kind: 'table-slot', chapter_id: '1' },
    { candidate_id: 'c5', kind: 'format-text', chapter_id: '1' },
    { candidate_id: 'c1', kind: 'text-placeholder', suggested_name: '重复候选', chapter_id: '2' },
  ], chapters);
  assert.deepEqual(result.fields.map((field) => field.candidate_id), ['c1', 'c2', 'c3']);
  assert.deepEqual(result.fields.map((field) => field.name), ['投标人名称', '投标人名称（2）', '法定代表人']);
  assert.equal(result.fields[0].subject, '资格证明文件');
  assert.equal(result.fields[0].fill_by, 'ai');
  assert.equal(result.fields[2].subject, '投标函');
  assert.equal(result.fields[2].fill_by, 'manual');
  assert.deepEqual(result.ignored_candidate_ids, ['c4', 'c5']);
});

test('buildTemplateFieldSelections: 未知章节的候选按自动填写章节处理', () => {
  const result = buildTemplateFieldSelections([
    { candidate_id: 'c9', kind: 'existing-content-control', suggested_name: '项目名称' },
  ]);
  assert.equal(result.fields.length, 1);
  assert.equal(result.fields[0].subject, '投标文件');
  assert.equal(result.fields[0].fill_by, 'ai');
  assert.equal(result.ignored_candidate_ids.length, 0);
});

test('buildTemplateFieldSelections: 同段已有空位候选时忽略重复的 after-label', () => {
  const result = buildTemplateFieldSelections([
    { candidate_id: 'b1', kind: 'underlined-space', location: 'body/2:p', suggested_name: '投标人名称', chapter_id: '1' },
    { candidate_id: 'a1', kind: 'after-label', location: 'body/2:p', suggested_name: '投标人名称', chapter_id: '1' },
    { candidate_id: 'a2', kind: 'after-label', location: 'body/9:p', suggested_name: '联系电话', chapter_id: '1' },
  ], [{ id: '1', title: '投标函', auto_fill: true, start_block: 0, end_block: 5 }]);
  assert.deepEqual(result.fields.map((field) => field.candidate_id), ['b1', 'a2']);
  assert.deepEqual(result.ignored_candidate_ids, ['a1']);
});

test('readBidTemplateLayout: 读取 template-final.docx 版式并返回给前端', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-layout-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const projectId = 7;
    const finalPath = path.join(dataDir, String(projectId), 'workspace', 'technical-plan', 'bid-template', 'template-final.docx');
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    fs.writeFileSync(finalPath, 'docx');
    const expected: TemplateLayoutFile = {
      version: 1,
      base_size: 10.5,
      blocks: [{ type: 'paragraph', index: 0, segments: [{ text: '投标函' }] }],
    };
    let called: { workspaceDir: string; input: string } | null = null;
    const openXml = {
      executablePath: '/fake/openxmlhelper',
      isAvailable: () => true,
      readTemplateLayout: async (workspaceDir: string, input: string) => {
        called = { workspaceDir, input };
        return expected;
      },
    } as unknown as OpenXmlHelperService;
    const svc = createBidTemplateService({ prisma: {} as never, openXml });
    const result = await svc.readBidTemplateLayout(projectId);
    assert.deepEqual(result.layout, expected);
    assert.equal(called!.workspaceDir, path.join(dataDir, String(projectId), 'workspace'));
    assert.equal(called!.input, 'technical-plan/bid-template/template-final.docx');
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('readBidTemplateLayout: 最终底稿不存在时给出重新抽取提示', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-layout-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const openXml = {
      executablePath: '/fake/openxmlhelper',
      isAvailable: () => true,
      readTemplateLayout: async () => {
        throw new Error('不应调用助手');
      },
    } as unknown as OpenXmlHelperService;
    const svc = createBidTemplateService({ prisma: {} as never, openXml });
    await assert.rejects(() => svc.readBidTemplateLayout(9), /请先重新抽取商务模板/);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

const fakeOpenXml = {
  executablePath: '/fake/openxmlhelper',
  isAvailable: () => true,
} as unknown as OpenXmlHelperService;

test('bidTemplate 附件: 图片写入工作区附件目录，可列出并解析为预览路径', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-attachment-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const svc = createBidTemplateService({ prisma: {} as never, openXml: fakeOpenXml });
    const saved = await svc.saveBidTemplateAttachment(3, { filename: '营业执照.png', buffer: TINY_PNG });
    assert.match(saved.attachment.path, /^technical-plan\/bid-template\/attachments\/\d+-[0-9a-f]{8}-营业执照\.png$/);
    assert.equal(saved.attachment.name, '营业执照.png');
    const list = await svc.listBidTemplateAttachments(3);
    assert.equal(list.attachments.length, 1);
    assert.equal(list.attachments[0].size, TINY_PNG.length);
    const resolved = await svc.resolveBidTemplateAttachment(3, list.attachments[0].name);
    assert.equal(resolved.mimeType, 'image/png');
    assert.equal(fs.readFileSync(resolved.absPath).length, TINY_PNG.length);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('bidTemplate 附件: 非图片扩展名拒绝上传', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-attachment-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const svc = createBidTemplateService({ prisma: {} as never, openXml: fakeOpenXml });
    await assert.rejects(
      () => svc.saveBidTemplateAttachment(3, { filename: '脚本.sh', buffer: Buffer.from('x') }),
      /仅支持上传图片/,
    );
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('saveBidTemplateFields: 普通字段与规则表分别落入 values / rule_tables', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-rule-table-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const projectId = 5;
    const dir = path.join(dataDir, String(projectId), 'workspace', 'technical-plan', 'bid-template');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'template-final.docx'), 'docx');
    fs.writeFileSync(path.join(dir, 'fields.json'), JSON.stringify({
      fields: [
        { id: 'f0001', name: '页码', fill_by: 'rule', kind: 'text' },
        { id: 'f0002', name: '投标人名称', fill_by: 'manual', kind: 'text' },
      ],
    }));
    let captured: Record<string, unknown> | null = null;
    const openXml = {
      executablePath: '/fake/openxmlhelper',
      isAvailable: () => true,
      fillTemplateFields: async (_workspaceDir: string, request: Record<string, unknown>) => {
        captured = request;
        return { ok: true };
      },
    } as unknown as OpenXmlHelperService;
    const svc = createBidTemplateService({ prisma: {} as never, openXml });
    const ruleTables = [{ field_ids: ['f0001'], rows: [{ from: 2, cells: [{ column: 2, value: '{{页码文字:5}}' }] }] }];
    await svc.saveBidTemplateFields(projectId, [{ id: 'f0002', value: '某公司' }], ruleTables);
    assert.ok(captured);
    assert.deepEqual((captured as Record<string, unknown>).values, [{ id: 'f0002', value: '某公司' }]);
    assert.deepEqual((captured as Record<string, unknown>).rule_tables, ruleTables);
    // 之后只改普通字段保存时，已保存的规则表仍随请求提交，不会丢失。
    captured = null;
    await svc.saveBidTemplateFields(projectId, [{ id: 'f0002', value: '某公司（更新）' }]);
    assert.ok(captured);
    assert.deepEqual((captured as Record<string, unknown>).rule_tables, ruleTables);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('saveBidTemplateFields: 支持选填字段 blank 留空并透传给 fill-template-fields', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-blank-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const projectId = 6;
    const dir = path.join(dataDir, String(projectId), 'workspace', 'technical-plan', 'bid-template');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'template-final.docx'), 'docx');
    fs.writeFileSync(path.join(dir, 'fields.json'), JSON.stringify({
      fields: [
        { id: 'f0001', name: '政策优惠明细', fill_by: 'ai', kind: 'text' },
        { id: 'f0002', name: '营业执照', fill_by: 'ai', kind: 'attachment' },
      ],
    }));
    let captured: Record<string, unknown> | null = null;
    const openXml = {
      executablePath: '/fake/openxmlhelper',
      isAvailable: () => true,
      fillTemplateFields: async (_workspaceDir: string, request: Record<string, unknown>) => {
        captured = request;
        return { ok: true };
      },
    } as unknown as OpenXmlHelperService;
    const svc = createBidTemplateService({ prisma: {} as never, openXml });
    const saved = await svc.saveBidTemplateFields(projectId, [{ id: 'f0001', blank: true }]);
    assert.equal(saved.filled, true);
    assert.equal(saved.fieldCount, 1);
    assert.ok(captured);
    assert.deepEqual((captured as Record<string, unknown>).values, [{ id: 'f0001', blank: true }]);

    // 附件路径越界/不存在在调用 C# 之前即被本地校验拦截。
    captured = null;
    await assert.rejects(
      () => svc.saveBidTemplateFields(projectId, [{ id: 'f0002', image: '../../etc/passwd.png' }]),
      /必须位于工作区 technical-plan\/bid-template\/attachments\/ 下/,
    );
    assert.equal(captured, null);
    await assert.rejects(
      () => svc.saveBidTemplateFields(projectId, [{ id: 'f0002', image: 'technical-plan/bid-template/attachments/missing.png' }]),
      /附件图片不存在/,
    );
    assert.equal(captured, null);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('readBidTemplateState: 返回资信库证据绑定，原件状态读取失败时降级为空', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bid-state-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dataDir;
  try {
    const projectId = 8;
    const dir = path.join(dataDir, String(projectId), 'workspace', 'technical-plan', 'bid-template');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'fields.json'), JSON.stringify({ fields: [{ id: 'f1', name: '营业执照', kind: 'attachment' }] }));
    fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify({
      bindings: [{
        fieldId: 'f1',
        library: 'company',
        libraryLabel: '公司资质',
        itemId: 'item',
        fileId: 'file',
        group: '示例公司',
        label: '营业执照',
        path: 'technical-plan/bid-template/attachments/1-a-营业执照.png',
        boundAt: '2026-12-29T00:00:00.000Z',
      }],
    }));
    const svc = createBidTemplateService({ prisma: {} as never, openXml: fakeOpenXml });
    const state = await svc.readBidTemplateState(projectId);
    assert.equal(state.evidenceBindings.length, 1);
    assert.equal(state.evidenceBindings[0].fieldId, 'f1');
    assert.equal(state.evidenceBindings[0].label, '营业执照');
    assert.deepEqual(state.tenderSources, []);
    const evidence = await svc.listBidTemplateEvidence(projectId);
    assert.equal(evidence.bindings.length, 1);
    assert.deepEqual(evidence.credentialFactsSections, []);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
