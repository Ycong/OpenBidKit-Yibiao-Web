// P1-1 查重 Worker：计算核心流水线、worker 正常完成、取消立即终止（<2s）。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { runDuplicatePipelineCore, type DuplicatePipelineEmit, type DuplicatePipelineInput } from './duplicate-analysis-core';
import { runDuplicatePipelineInWorker } from './duplicate-analysis-host';
import type { DuplicateFile } from '../utils/duplicateAnalysisHelpers';

async function withWorkspace(run: (paths: { workspaceDir: string; contentDir: string; bidFiles: DuplicateFile[] }) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dup-worker-'));
  try {
    const workspaceDir = path.join(dir, 'workspace');
    const bidsDir = path.join(workspaceDir, 'bids');
    await fs.mkdir(bidsDir, { recursive: true });
    const paragraph = '本项目实施过程中将严格执行国家相关标准和行业规范，确保工程质量与进度满足招标文件要求。';
    const markdown = [`# 第一章 项目概述`, '', paragraph, '', '## 1.1 项目背景', '', paragraph, '', '## 1.2 建设目标', '', paragraph].join('\n');
    await fs.writeFile(path.join(bidsDir, 'a.md'), `${markdown}\n`, 'utf-8');
    await fs.writeFile(path.join(bidsDir, 'b.md'), `${markdown}\n额外补充一句用于区分两份文件。\n`, 'utf-8');
    const bidFiles: DuplicateFile[] = [
      { id: 'a', file_path: 'bids/a.md', file_name: 'a.md', extension: '.md', size: 1, modified_at: '' },
      { id: 'b', file_path: 'bids/b.md', file_name: 'b.md', extension: '.md', size: 1, modified_at: '' },
    ];
    await run({ workspaceDir, contentDir: path.join(dir, 'contents'), bidFiles });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('查重计算核心：完整流水线在小文件上完成并产出重复正文句子', async () => {
  await withWorkspace(async ({ workspaceDir, contentDir, bidFiles }) => {
    const events: Array<{ section: string; partial: Record<string, unknown> }> = [];
    const emit: DuplicatePipelineEmit = (section, partial) => {
      events.push({ section, partial });
    };
    const input: DuplicatePipelineInput = { workspaceDir, contentDir, tenderFiles: [], bidFiles };
    const status = await runDuplicatePipelineCore(input, emit);
    assert.equal(status, 'success');
    assert.ok(events.some((event) => event.section === 'metadataAnalysis' && event.partial.message === '元数据分析完成'));
    const contentExtraction = events.find((event) => event.section === 'metadataAnalysis' && Array.isArray(event.partial.contentFiles) && (event.partial.contentFiles as unknown[]).length === 2);
    assert.ok(contentExtraction, '应上报两份文件的正文提取结果');
    const contentDone = events.find((event) => event.section === 'contentAnalysis' && event.partial.status === 'success');
    assert.ok(contentDone, '正文比对应完成');
    assert.ok(Array.isArray(contentDone?.partial.duplicateSentences));
    assert.ok((contentDone?.partial.duplicateSentences as unknown[]).length > 0, '应识别出重复正文句子');
    const outlineDone = events.find((event) => event.section === 'outlineAnalysis' && event.partial.status === 'success');
    assert.ok(outlineDone, '目录分析应完成');
    // 正文产物已落盘
    const files = await fs.readdir(contentDir);
    assert.equal(files.filter((name) => name.endsWith('.md')).length, 2);
  });
});

test('查重 Worker：真实 worker_threads 完成流水线并按顺序回调小节进度', async () => {
  await withWorkspace(async ({ workspaceDir, contentDir, bidFiles }) => {
    const sections: string[] = [];
    const status = await runDuplicatePipelineInWorker({
      input: { workspaceDir, contentDir, tenderFiles: [], bidFiles },
      onSection: (section, partial) => {
        if (partial.status === 'success') sections.push(section);
      },
    });
    assert.equal(status, 'success');
    assert.ok(sections.includes('outlineAnalysis'));
    assert.ok(sections.includes('contentAnalysis'));
    assert.ok(sections.includes('imageAnalysis'));
    assert.ok(sections.includes('metadataAnalysis'));
  });
});

test('查重 Worker：取消后立即终止 worker 并拒绝（<2s）', async () => {
  const controller = new AbortController();
  const startedAt = Date.now();
  const script = [
    "const { parentPort } = require('node:worker_threads');",
    "parentPort.postMessage({ type: 'section', section: 'metadataAnalysis', partial: { message: 'started' } });",
    'setInterval(() => {}, 1000);',
  ].join('\n');
  let sawSection = false;
  await assert.rejects(
    () => runDuplicatePipelineInWorker({
      input: { workspaceDir: '/tmp', contentDir: '/tmp', tenderFiles: [], bidFiles: [] },
      signal: controller.signal,
      createWorker: () => new Worker(script, { eval: true }),
      onSection: () => {
        sawSection = true;
        controller.abort(new Error('用户取消查重'));
      },
    }),
    /用户取消查重/,
  );
  const elapsed = Date.now() - startedAt;
  assert.equal(sawSection, true);
  assert.ok(elapsed < 2000, `取消应在 2s 内结束，实际 ${elapsed}ms`);
});
