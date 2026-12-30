import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { createTechnicalPlanStore } from './store';

test('applyClassifiedOutlineNodes：写回分类与 rule_basis、保留正文，并更新 format_sources/no_format_node_ids', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tp-classify-'));
  const previousDataDir = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dir;
  try {
    const ts = '2026-01-01T00:00:00.000Z';
    const metaRow: Record<string, any> = {
      projectId: 1,
      workflowKind: 'technical-plan',
      step: 'outline-generation',
      bidAnalysisMode: 'key',
      bidAnalysisSelectedTaskIdsJson: null,
      bidSectionMode: 'single',
      bidSectionsJson: null,
      outlineMode: 'response-file',
      outlineExpansionMode: 'ai-complement',
      mirrorProcurementEnabled: true,
      outlineProjectName: '测试项目',
      outlineProjectOverview: '',
      tenderFilesJson: null,
      tenderMarkdownPath: null,
      tenderFileName: null,
      tenderMarkdownChars: 0,
      tenderMarkdownHash: null,
      tenderParserLabel: null,
      tenderImportedAt: null,
      createdAt: ts,
      updatedAt: ts,
    };
    const nodes: Array<Record<string, any>> = [
      {
        projectId: 1, nodeId: 'n1', parentNodeId: null, sortOrder: 0, level: 1,
        title: '投标函', description: '', content: '已有正文一', isMirror: false,
        mirrorSourceText: null, outlineAttribute: 'technical', contentMode: 'unclassified', contentModeNote: null,
        ruleBasis: null, createdAt: ts, updatedAt: ts,
      },
      {
        projectId: 1, nodeId: 'n2', parentNodeId: null, sortOrder: 1, level: 1,
        title: '资格证明文件', description: '', content: '已有正文二', isMirror: false,
        mirrorSourceText: null, outlineAttribute: 'technical', contentMode: 'unclassified', contentModeNote: null,
        ruleBasis: null, createdAt: ts, updatedAt: ts,
      },
    ];
    const tasks: Array<Record<string, any>> = [{
      projectId: 1, type: 'outline-generation', taskId: 'outline-1', status: 'success', progress: 70,
      logsJson: ['已完成'], statsJson: { format_sources: { old: { start: 1, end: 2 } }, no_format_node_ids: ['old'] },
      error: null, pauseRequested: 0, startedAt: ts, updatedAt: ts,
    }];
    const fake: any = {
      technicalPlanMeta: {
        findUnique: async () => metaRow,
        create: async () => metaRow,
        update: async ({ data }: any) => {
          for (const [key, value] of Object.entries(data)) if (value !== undefined) metaRow[key] = value;
          return metaRow;
        },
      },
      technicalPlanBidItem: { findMany: async () => [] },
      technicalPlanReferenceDoc: { findMany: async () => [] },
      technicalPlanGlobalFactGroup: { findMany: async () => [] },
      technicalPlanContentSection: { findMany: async () => [] },
      technicalPlanContentPlan: { findMany: async () => [] },
      technicalPlanOutlineNode: {
        findMany: async () => nodes.map((node) => ({ ...node })),
        updateMany: async ({ where, data }: any) => {
          const node = nodes.find((item) => item.nodeId === where.nodeId);
          if (!node) return { count: 0 };
          Object.assign(node, data);
          return { count: 1 };
        },
      },
      technicalPlanTask: {
        findMany: async () => tasks.map((task) => ({ ...task })),
        upsert: async ({ where, create, update }: any) => {
          let task = tasks.find((item) => item.type === where.projectId_type.type);
          if (!task) {
            task = { projectId: 1, type: where.projectId_type.type, ...create };
            tasks.push(task!);
          } else {
            Object.assign(task, update);
          }
          return { ...task! };
        },
      },
      $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(fake),
    };
    const store = createTechnicalPlanStore(fake as PrismaClient);
    const applied = await store.applyClassifiedOutlineNodes(1, [
      { node_id: 'n1', content_mode: 'rule-page', rule_basis: 'both', source: { start: 2, end: 5 } },
      { node_id: 'n2', content_mode: 'template-fill', source: null },
    ]);

    assert.equal(nodes[0].contentMode, 'rule-page');
    assert.equal(nodes[0].ruleBasis, 'both');
    assert.equal(nodes[0].content, '已有正文一');
    assert.equal(nodes[1].contentMode, 'template-fill');
    assert.equal(nodes[1].ruleBasis, null);
    assert.equal(nodes[1].content, '已有正文二');
    const outline = applied.outlineData?.outline || [];
    assert.equal(outline[0].contentMode, 'rule-page');
    assert.equal(outline[0].ruleBasis, 'both');
    assert.equal(outline[1].contentMode, 'template-fill');
    const stats = applied.outlineGenerationTask?.stats as Record<string, any>;
    assert.deepEqual(stats.format_sources, {
      old: { start: 1, end: 2 },
      n1: { start: 2, end: 5 },
    });
    assert.deepEqual(stats.no_format_node_ids.sort(), ['n2', 'old']);
  } finally {
    if (previousDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previousDataDir;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
