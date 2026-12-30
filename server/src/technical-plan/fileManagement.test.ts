// P0-1 技术方案文件管理：移除单份招标 / 移除原方案 / 已标价工程量清单导入与移除。
// 用内存假 Prisma + 临时工作区目录验证 store 行为（不依赖 Postgres）。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Prisma, type PrismaClient } from '@prisma/client';
import { createTechnicalPlanStore } from './store';
import type { ParsedImport } from '../document/parser';

type Row = Record<string, any>;

function doc(fileName: string, markdown: string, extra: Partial<ParsedImport> = {}): ParsedImport {
  return {
    fileName,
    markdown,
    parserLabel: 'test-parser',
    chars: markdown.replace(/\s+/g, '').length,
    hash: `hash-${fileName}`,
    fallbackToLocal: false,
    ...extra,
  };
}

function createFakePrisma() {
  const baseMeta = (): Row => ({
    projectId: 1,
    workflowKind: 'technical-plan',
    step: 'document-analysis',
    bidAnalysisMode: 'key',
    outlineMode: 'aligned',
    outlineExpansionMode: 'ai-complement',
    mirrorProcurementEnabled: true,
    tenderFileName: null,
    tenderMarkdownPath: null,
    tenderMarkdownHash: null,
    tenderMarkdownChars: 0,
    tenderOriginalMarkdownPath: null,
    tenderOriginalMarkdownHash: null,
    tenderOriginalMarkdownChars: 0,
    tenderParserLabel: null,
    tenderImportedAt: null,
    tenderFilesJson: null,
    originalPlanFileName: null,
    originalPlanMarkdownPath: null,
    originalPlanMarkdownHash: null,
    originalPlanMarkdownChars: 0,
    originalPlanParserLabel: null,
    originalPlanImportedAt: null,
    pricedBoqFileName: null,
    pricedBoqMarkdownPath: null,
    pricedBoqMarkdownHash: null,
    pricedBoqMarkdownChars: 0,
    pricedBoqParserLabel: null,
    pricedBoqImportedAt: null,
    pricedBoqSourcePath: null,
    pricedBoqSourceKind: null,
    bidAnalysisSelectedTaskIdsJson: null,
    bidSectionsJson: null,
    outlineProjectName: null,
    outlineProjectOverview: null,
    outlineWordControlOptionsJson: null,
    outlineWordControlSnapshotJson: null,
    contentGenerationOptionsJson: null,
    contentGenerationRuntimeJson: null,
    contentIllustrationPlanJson: null,
    bidSectionMode: 'single',
    bidSectionAutoMode: null,
    bidSectionExtractionStatus: 'idle',
    bidSectionExtractionError: null,
    selectedSectionId: null,
    selectedSectionTitle: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  let meta: Row | null = null;
  const calls: Array<{ model: string; op: string; args: any }> = [];
  const jsonField = (value: unknown) => {
    if (value === Prisma.DbNull || value === Prisma.JsonNull) return null;
    return value;
  };
  const record = (model: string, op: string, args: any) => {
    calls.push({ model, op, args });
    return args;
  };
  const readDelegate = (model: string) => ({
    findMany: async (args: any) => {
      record(model, 'findMany', args);
      return [];
    },
    findFirst: async (args: any) => {
      record(model, 'findFirst', args);
      return null;
    },
    deleteMany: async (args: any) => {
      record(model, 'deleteMany', args);
      return { count: 0 };
    },
    updateMany: async (args: any) => {
      record(model, 'updateMany', args);
      return { count: 1 };
    },
  });

  const fake = {
    technicalPlanMeta: {
      findUnique: async () => meta,
      create: async ({ data }: any) => {
        meta = { ...baseMeta(), ...data };
        return meta;
      },
      update: async ({ data }: any) => {
        assert.ok(meta, 'updateMeta 前必须已 ensureMetaRow');
        const next: Row = { ...meta };
        for (const [key, value] of Object.entries(data)) {
          if (value !== undefined) next[key] = jsonField(value);
        }
        meta = next;
        return meta;
      },
    },
    technicalPlanTask: readDelegate('technicalPlanTask'),
    technicalPlanBidItem: readDelegate('technicalPlanBidItem'),
    technicalPlanReferenceDoc: readDelegate('technicalPlanReferenceDoc'),
    technicalPlanGlobalFactGroup: readDelegate('technicalPlanGlobalFactGroup'),
    technicalPlanContentSection: readDelegate('technicalPlanContentSection'),
    technicalPlanContentPlan: readDelegate('technicalPlanContentPlan'),
    technicalPlanOutlineNode: {
      ...readDelegate('technicalPlanOutlineNode'),
      findMany: async (args: any) => {
        record('technicalPlanOutlineNode', 'findMany', args);
        // 仅 priced-boq 失效查询有 contentMode 条件；返回一个待失效节点。
        if (args?.where?.contentMode === 'priced-boq') return [{ nodeId: '1.1' }];
        return [];
      },
    },
    $transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(fake),
  };

  return {
    prisma: fake as unknown as PrismaClient,
    calls,
    meta: () => meta,
    callsOf: (model: string, op: string) => calls.filter((c) => c.model === model && c.op === op),
  };
}

async function withDataDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tp-filemgr-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dir;
  try {
    await run(dir);
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('移除单份招标文件后按剩余来源重合并，移除最后一份后清空招标状态', async () => {
  await withDataDir(async (dir) => {
    const fake = createFakePrisma();
    const store = createTechnicalPlanStore(fake.prisma);
    const workspace = path.join(dir, '1', 'workspace');

    let result = await store.importTenderDocument(1, [doc('a.docx', '# A\n内容A'), doc('b.pdf', '# B\n内容B')]);
    assert.equal(result.success, true);
    assert.equal(result.state.tenderFiles.length, 2);
    const [first, second] = result.state.tenderFiles as Array<Record<string, any>>;
    assert.equal(result.state.tenderFile?.fileName, '2 份招标文件');

    const unknown = await store.removeTenderDocument(1, 'not-exist');
    assert.equal(unknown.success, false);
    assert.match(unknown.message, /未找到/);

    result = await store.removeTenderDocument(1, String(first.id));
    assert.equal(result.success, true);
    assert.match(result.markdown, /# B/);
    assert.doesNotMatch(result.markdown, /# A/);
    assert.equal(result.state.tenderFiles.length, 1);
    assert.equal(result.state.tenderFiles[0].id, second.id);
    assert.equal(result.state.tenderFile?.fileName, 'b.pdf');
    assert.equal(result.state.tenderFile?.parserLabel, 'test-parser');
    assert.equal(result.state.step, 'document-analysis');
    // 下游任务/大纲/正文被清空
    assert.ok(fake.callsOf('technicalPlanOutlineNode', 'deleteMany').length >= 1);
    assert.ok(fake.callsOf('technicalPlanContentSection', 'deleteMany').length >= 1);
    // tender.md 与 tender-original.md 重写为剩余内容
    const tenderMarkdown = await fs.readFile(path.join(workspace, 'technical-plan', 'tender.md'), 'utf8');
    assert.match(tenderMarkdown, /# B/);
    assert.doesNotMatch(tenderMarkdown, /# A/);
    const tenderOriginal = await fs.readFile(path.join(workspace, 'technical-plan', 'tender-original.md'), 'utf8');
    assert.match(tenderOriginal, /# B/);
    // 被移除来源的分源文件已删除
    await assert.rejects(fs.access(path.join(workspace, String(first.markdownPath))));

    result = await store.removeTenderDocument(1, String(second.id));
    assert.equal(result.success, true);
    assert.equal(result.state.tenderFile, null);
    assert.equal(result.state.tenderFiles.length, 0);
    await assert.rejects(fs.access(path.join(workspace, 'technical-plan', 'tender.md')));
    await assert.rejects(fs.access(path.join(workspace, 'technical-plan', 'tender-original.md')));
  });
});

test('原方案可独立移除，文件与 meta 同步清理并恢复 ai-complement', async () => {
  await withDataDir(async (dir) => {
    const fake = createFakePrisma();
    const store = createTechnicalPlanStore(fake.prisma);
    const workspace = path.join(dir, '1', 'workspace');

    let result = await store.importOriginalPlanDocument(1, [doc('original.docx', '# 原方案\n旧内容')]);
    assert.equal(result.success, true);
    assert.equal(result.state.originalPlanFile?.fileName, 'original.docx');
    await fs.access(path.join(workspace, 'technical-plan', 'original-plan.md'));

    const removed = await store.removeOriginalPlanDocument(1);
    assert.equal(removed.success, true);
    assert.equal(removed.state.originalPlanFile, null);
    assert.equal(removed.state.outlineExpansionMode, 'ai-complement');
    await assert.rejects(fs.access(path.join(workspace, 'technical-plan', 'original-plan.md')));

    const again = await store.removeOriginalPlanDocument(1);
    assert.equal(again.success, true);
    assert.match(again.message, /没有已上传的原方案/);
  });
});

test('已标价工程量清单导入/读取/移除闭环，并仅失效 priced-boq 小节', async () => {
  await withDataDir(async (dir) => {
    const fake = createFakePrisma();
    const store = createTechnicalPlanStore(fake.prisma);
    const workspace = path.join(dir, '1', 'workspace');
    const boqDir = path.join(workspace, 'technical-plan');

    const badExt = await store.importPricedBoqDocument(1, [doc('boq.txt', '# 清单')]);
    assert.equal(badExt.success, false);
    assert.match(badExt.message, /仅支持/);

    const pdfBytes = Buffer.from('%PDF-fake-bytes');
    let result = await store.importPricedBoqDocument(1, [doc('boq.pdf', '# BOQ\n工程清单', { originalBytes: pdfBytes })]);
    assert.equal(result.success, true);
    assert.equal(result.state.pricedBoqFile?.fileName, 'boq.pdf');
    assert.equal(result.state.pricedBoqFile?.sourceKind, 'pdf');
    assert.equal(result.state.pricedBoqFile?.sourcePath, 'technical-plan/priced-boq-source.pdf');
    assert.match(await store.readPricedBoqMarkdown(1), /# BOQ/);
    assert.deepEqual(await fs.readFile(path.join(boqDir, 'priced-boq-source.pdf')), pdfBytes);

    const removed = await store.removePricedBoqDocument(1);
    assert.equal(removed.success, true);
    assert.equal(removed.state.pricedBoqFile, null);
    assert.equal(await store.readPricedBoqMarkdown(1), '');
    await assert.rejects(fs.access(path.join(boqDir, 'priced-boq.md')));
    await assert.rejects(fs.access(path.join(boqDir, 'priced-boq-source.pdf')));
    // 只清 contentMode='priced-boq' 的节点正文与对应 section/plan
    const nodeUpdates = fake.callsOf('technicalPlanOutlineNode', 'updateMany');
    assert.ok(nodeUpdates.some((call) => call.args?.where?.nodeId?.in?.includes('1.1')));
    for (const model of ['technicalPlanContentSection', 'technicalPlanContentPlan']) {
      assert.ok(fake.callsOf(model, 'deleteMany').some((call) => call.args?.where?.nodeId?.in?.includes('1.1')));
    }

    // 无原件字节的 docx 导入：不保留 sourcePath/sourceKind，且清理旧的 pdf 副本。
    result = await store.importPricedBoqDocument(1, [doc('boq.docx', '# BOQ v2')]);
    assert.equal(result.success, true);
    assert.equal(result.state.pricedBoqFile?.sourceKind, undefined);
    assert.equal(result.state.pricedBoqFile?.sourcePath, undefined);
    await assert.rejects(fs.access(path.join(boqDir, 'priced-boq-source.pdf')));

    const again = await store.removePricedBoqDocument(1);
    assert.equal(again.success, true);
    assert.equal(again.state.pricedBoqFile, null);
  });
});
