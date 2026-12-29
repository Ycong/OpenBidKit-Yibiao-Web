import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  createPreset,
  importFile,
  listPresets,
  loadState,
  removeFile,
  saveUiState,
  selectPreset,
  updatePreset,
} from './store';
import { normalizeFixRules, normalizeProfile, listBuiltinPresets } from './presets';
import { mapFixReport, mapReport, summaryOfGroups } from './report';
import { readFixedDocument, runBlindCheckFix, runBlindCheckInspection } from './service';
import type { OpenXmlHelperService } from '../openxml/service';

let dataDir = '';
let oldDataDir: string | undefined;

before(async () => {
  oldDataDir = process.env.YIBIAO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-blind-check-test-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
});

after(async () => {
  if (oldDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = oldDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
});

const fakeInspectReport = {
  summary: { high: 1, medium: 1, low: 0, total: 2 },
  stats: { paragraphs: 3, body_paragraphs: 2, table_paragraphs: 1, tables: 1, sections: 1, toc_entries: 0, headings: 1, heading_sources: { manual: 1 }, cover_paragraphs: 0, images: 0, image_formats: {}, vector_images: 0, rules_checked: 12, duration_ms: 30 },
  rule_errors: ['规则 X 未执行'],
  groups: [
    { rule_id: 'page.margins', rule_title: '页边距', category: 'page', severity: 'high', message: '页边距不符合预设', count: 1, samples: [{ where: '全文', text: '上边距 3cm', detail: '要求 2.5cm', origin: 'preset', hint: '改为 2.5cm' }] },
    { rule_id: 'struct.empty_paragraph', rule_title: '空段落', category: 'structure', severity: 'medium', message: '存在空段落', count: 1, items: [{ where: 'p2', text: '', detail: '空段落', locator: 'p2' }] },
  ],
};

function fakeService(written: Buffer): Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump' | 'blindCheckEdit'> {
  return {
    isAvailable: () => true,
    executablePath: '/fake/openxmlhelper',
    blindCheckInspect: async () => ({ report: fakeInspectReport, result: { ok: true } as never }),
    blindCheckDump: async () => ({ report: { text: '[p1] 测试正文', images: [] }, result: { ok: true } as never }),
    blindCheckEdit: async () => ({ report: {}, result: { ok: true } as never }),
    blindCheckFix: async (_workspaceDir, request) => {
      const output = String((request as { output?: string }).output || '');
      await fs.writeFile(path.join(dataDir, '1', 'workspace', output), written);
      return {
        report: {
          output,
          source_bytes: 10,
          output_bytes: written.length,
          fixes: { 'page.margins': 1 },
          notes: ['页边距已修改'],
          validation: { checked: true, skipped_reason: '', original_errors: 0, fixed_errors: 0 },
          heading_fallback: true,
          after: {
            summary: { high: 0, medium: 1, low: 0, total: 1 },
            stats: fakeInspectReport.stats,
            rule_errors: [],
            groups: [fakeInspectReport.groups[1]],
          },
        },
        result: { ok: true } as never,
      };
    },
  } as Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump' | 'blindCheckEdit'>;
}

test('presets: 内置预设与默认修复项', () => {
  const builtins = listBuiltinPresets();
  assert.deepEqual(builtins.map((preset) => preset.id), ['builtin-general', 'builtin-neimenggu', 'builtin-hebei', 'builtin-sichuan']);
  const general = builtins[0];
  assert.equal(general.profile.page.paper, 'A4');
  assert.equal(general.profile.body.font_cn, '宋体');
  assert.equal(general.profile.image.check_color, false);
  const fixed = normalizeFixRules(undefined);
  assert.ok(fixed.includes('page.margins'));
  assert.ok(!fixed.includes('text.english_punct'));
  assert.deepEqual(normalizeFixRules(['text.english_punct', 'unknown', 'struct.toc']), ['text.english_punct', 'struct.toc']);
});

test('presets: normalizeProfile 合并局部覆盖并规范化非法值', () => {
  const profile = normalizeProfile({
    page: { paper: 'A3', margin_top_cm: 99 },
    body: { size_pt: 1, allow_bold: null },
    privacy: { keywords: [' 甲公司 ', '甲公司', ''] },
    rules: { 'page.margins': { severity: 'high', enabled: false }, 'bad.rule': { severity: 'low' } },
  });
  assert.equal(profile.page.paper, 'A3');
  assert.equal(profile.page.margin_top_cm, 10);
  assert.equal(profile.body.size_pt, 5);
  assert.equal(profile.body.allow_bold, null);
  assert.deepEqual(profile.privacy.keywords, ['甲公司']);
  assert.deepEqual(profile.rules['page.margins'], { severity: 'high', enabled: false });
  assert.equal(profile.rules['bad.rule'], undefined);
});

test('report: 映射程序检查与修复报告', () => {
  const mapped = mapReport(fakeInspectReport);
  assert.deepEqual(mapped.summary, { high: 1, medium: 1, low: 0, total: 2 });
  assert.equal(mapped.stats.paragraphs, 3);
  assert.equal(mapped.stats.bodyParagraphs, 2);
  assert.equal(mapped.stats.tocEntries, 0);
  assert.equal(mapped.groups.length, 2);
  assert.equal(mapped.groups[0].id, 'g0');
  assert.equal(mapped.groups[0].ruleId, 'page.margins');
  assert.equal(mapped.groups[0].samples[0].where, '全文');
  assert.equal(mapped.groups[1].items?.[0].locator, 'p2');
  assert.deepEqual(mapped.ruleErrors, ['规则 X 未执行']);
  const fix = mapFixReport({
    source_bytes: 10,
    output_bytes: 20,
    fixes: { 'page.margins': 1 },
    notes: ['ok'],
    validation: { checked: true, skipped_reason: '', original_errors: 0, fixed_errors: 0 },
    after: fakeInspectReport,
  });
  assert.equal(fix.sourceBytes, 10);
  assert.equal(fix.outputBytes, 20);
  assert.deepEqual(fix.fixes, { 'page.margins': 1 });
  assert.equal(fix.afterSummary?.total, 2);
  assert.equal(fix.afterStats?.durationMs, 30);
  assert.equal(summaryOfGroups(mapReport(fakeInspectReport).groups, new Set(['page.margins'])).total, 1);
});

test('store: 导入、预设、清理与文件签名', async () => {
  const docx = Buffer.from('PK\u0003\u0004fake-docx-content');
  let state = await importFile(1, '测试标书.docx', docx);
  assert.equal(state.file?.fileName, '测试标书.docx');
  assert.equal(state.step, 'preset');
  assert.ok(state.currentSignature);
  const presets = await listPresets(1);
  const created = await createPreset(1, { name: '我的暗标预设', basePresetId: 'builtin-general' });
  assert.equal(created.preset.builtin, false);
  assert.equal(created.preset.name, '我的暗标预设');
  state = await updatePreset(1, created.preset.id, { profile: { page: { paper: 'A3' } } });
  assert.equal(state.presetId, created.preset.id);
  state = await saveUiState(1, { fixRules: ['struct.toc', 'bad'] });
  assert.deepEqual(state.fixRules, ['struct.toc']);
  const signatureBefore = state.currentSignature;
  const selected = await selectPreset(1, 'builtin-general');
  assert.equal(selected.presetId, 'builtin-general');
  assert.notEqual(selected.currentSignature, signatureBefore);
  state = await removeFile(1);
  assert.equal(state.file, null);
  assert.equal(state.step, 'upload');
  const cleared = await importFile(1, 'again.docx', docx);
  assert.equal(cleared.file?.fileName, 'again.docx');
  assert.equal((await loadState(1)).file?.fileName, 'again.docx');
});

test('service: 程序检查、修复与下载闭环（假助手）', async () => {
  const docx = Buffer.from('PK\u0003\u0004service-docx-content');
  await importFile(1, 'service.docx', docx);
  const inspected = await runBlindCheckInspection(1, { openXml: fakeService(Buffer.from('PKfixed')) });
  assert.equal(inspected.result.status, 'success');
  assert.equal(inspected.result.summary?.total, 2);
  assert.equal(inspected.result.groups.length, 2);
  assert.equal(inspected.resultStale, false);
  const fixed = await runBlindCheckFix(1, { fixRules: ['page.margins'], deps: { openXml: fakeService(Buffer.from('PKfixed')) } });
  assert.equal(fixed.fixResult.status, 'success');
  assert.equal(fixed.fixResult.beforeSummary?.total, 1);
  assert.equal(fixed.fixResult.afterSummary?.total, 0);
  assert.equal(fixed.fixResult.items?.[0].id, 'g0');
  assert.equal(fixed.fixResult.items?.[0].fixed, 1);
  assert.equal(fixed.fixResult.items?.[0].pending, 0);
  assert.equal(fixed.fixResult.agent, null);
  assert.deepEqual(fixed.fixResult.fixes, { 'page.margins': 1 });
  assert.equal(fixed.fixedDocumentAvailable, true);
  const download = await readFixedDocument(1);
  assert.equal(download.fileName, 'service_已修复.docx');
  assert.equal(download.buffer.toString(), 'PKfixed');
  await assert.rejects(() => runBlindCheckFix(1, { fixRules: [], deps: { openXml: fakeService(Buffer.from('PKfixed')) } }), /至少选择一项修复内容/);
});
