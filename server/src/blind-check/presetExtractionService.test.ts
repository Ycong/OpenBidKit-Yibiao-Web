import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { AgentRunTaskPayload, AgentService } from '../agent/types';
import type { OpenXmlHelperService } from '../openxml/service';
import {
  deletePreset,
  importFile,
  listPresets,
  loadState,
  readPresetTender,
  resolveWorkspacePath,
} from './store';
import { runBlindCheckPresetExtraction } from './presetExtractionService';
import { runBlindCheckAiReview, runBlindCheckInspection } from './service';
import type { BlindCheckPresetSource } from './types';

let dataDir = '';
let oldDataDir: string | undefined;

before(async () => {
  oldDataDir = process.env.YIBIAO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-preset-extraction-test-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
});

after(async () => {
  if (oldDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = oldDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
});

const TENDER = [
  '技术标正文采用宋体四号字，行距固定值25磅，首行缩进2字符。',
  '技术标页边距上下左右均为2.5厘米。',
  '技术标页眉不得有内容，页脚只准出现页码。',
  '技术标正文不得使用加粗、彩色文字。',
  '技术标正文两端对齐。',
].join('\n');

const AI_OUTPUT = {
  fields: {
    'body.font_cn': { value: '宋体', evidence: '技术标正文采用宋体四号字' },
    'body.size_pt': { value: '四号', evidence: '技术标正文采用宋体四号字' },
    'body.line_pt': { value: '25磅', evidence: '行距固定值25磅' },
    'body.first_line_indent_chars': { value: '2字符', evidence: '首行缩进2字符' },
    'page.margin_top_cm': { value: '2.5厘米', evidence: '技术标页边距上下左右均为2.5厘米' },
    'structure.forbid_header_content': { value: '不得有内容', evidence: '技术标页眉不得有内容' },
    'structure.page_number': { value: '页脚只准出现页码', evidence: '页脚只准出现页码' },
    'body.allow_bold': { value: 'false', evidence: '技术标正文不得使用加粗、彩色文字' },
    'body.allow_color': { value: 'false', evidence: '技术标正文不得使用加粗、彩色文字' },
    'body.alignment': { value: '两端对齐', evidence: '技术标正文两端对齐' },
    'body.font_en': { value: 'Arial', evidence: '原文没有这个依据' },
    'unknown.field': { value: 'x', evidence: 'x' },
  },
  manual: ['标题居中'],
  notes: '备注',
};

test('preset-extraction-service: 从技术方案招标文件提取并生成我的预设', async () => {
  await importFile(1, 'bid.docx', Buffer.from('PK\u0003\u0004preset-docx'));
  const tenderFile = resolveWorkspacePath(1, 'technical-plan/tender.md');
  await fs.mkdir(path.dirname(tenderFile), { recursive: true });
  await fs.writeFile(tenderFile, TENDER, 'utf8');
  let captured: Record<string, unknown> | null = null;
  const requestJson = async (request: Record<string, unknown>) => {
    captured = request;
    return AI_OUTPUT;
  };
  const result = await runBlindCheckPresetExtraction(1, { source: 'technical-plan', requestJson });
  assert.ok(captured);
  assert.equal(typeof (captured as unknown as { validator?: unknown }).validator, 'function');
  assert.throws(() => (captured as unknown as { validator: (value: unknown) => void }).validator({}), /暗标格式提取结果必须包含 fields 对象/);
  assert.doesNotThrow(() => (captured as unknown as { validator: (value: unknown) => void }).validator(AI_OUTPUT));
  const messages = (captured as unknown as { messages: Array<{ content: string }> }).messages;
  assert.match(messages[1].content, /技术标正文采用宋体四号字/);
  assert.equal((captured as unknown as { max_retries: number }).max_retries, 2);
  assert.equal(result.preset.builtin, false);
  assert.equal(result.preset.name, '技术方案招标文件（AI 提取）');
  assert.ok(result.preset.source);
  assert.equal(result.preset.source?.tenderName, '技术方案招标文件');
  assert.equal(result.preset.source?.fields['body.size_pt'].value, 14);
  assert.equal(result.preset.source?.fields['body.font_en'].verified, false);
  assert.equal(result.fieldCount, Object.keys(result.preset.source?.fields || {}).length);
  assert.equal(result.fieldCount, 12);
  assert.equal(result.unverified, 1);
  assert.equal(result.preset.profile.body.font_cn, '宋体');
  assert.equal(result.preset.profile.body.line_rule, 'exact');
  assert.equal(result.preset.profile.body.size_pt, 14);
  assert.equal(result.preset.profile.structure.page_number, 'footer_only');
  assert.equal(result.preset.description, '由 AI 从「技术方案招标文件」提取 12 项格式要求，请逐项核对');
  assert.deepEqual(result.preset.source?.manual, ['标题居中']);
  assert.ok(result.preset.source?.unspecified.includes('page.margin_bottom_cm'));
  assert.equal(result.state.presetId, result.preset.id);
  assert.equal(result.state.step, 'preset');
  const listed = await listPresets(1);
  assert.ok(listed.some((preset) => preset.id === result.preset.id && preset.source?.fields['body.font_cn']));
  assert.equal((await readPresetTender(1, result.preset.id))?.content, TENDER);

  await assert.rejects(
    () => runBlindCheckPresetExtraction(2, { source: 'technical-plan', requestJson }),
    /技术方案中暂无招标文件/,
  );
  await assert.rejects(
    () => runBlindCheckPresetExtraction(1, { source: 'file', fileName: '空.docx', content: '', requestJson }),
    /招标文件中没有可读取的文字/,
  );
  await assert.rejects(
    () => runBlindCheckPresetExtraction(1, { source: 'file', fileName: '空.docx', content: TENDER, requestJson: async () => ({}) }),
    /AI 未从招标文件片段中提取到可检查的格式要求/,
  );
});

test('preset-extraction-service: 本地文件来源、重名预设与删除清理', async () => {
  const requestJson = async () => AI_OUTPUT;
  const fromFile = await runBlindCheckPresetExtraction(1, {
    source: 'file',
    fileName: '本地招标.docx',
    content: `其他说明\n${TENDER}`,
    requestJson,
  });
  assert.equal(fromFile.preset.name, '本地招标（AI 提取）');
  assert.equal(fromFile.preset.source?.tenderName, '本地招标.docx');
  assert.equal((await readPresetTender(1, fromFile.preset.id))?.fileName, '本地招标.docx');
  const second = await runBlindCheckPresetExtraction(1, {
    source: 'file',
    fileName: '本地招标.docx',
    content: TENDER,
    requestJson,
  });
  assert.equal(second.preset.name, '本地招标（AI 提取）（2）');
  const deleted = await deletePreset(1, fromFile.preset.id);
  assert.equal(deleted.presetId !== fromFile.preset.id, true);
  assert.equal(await readPresetTender(1, fromFile.preset.id), null);
  assert.ok((await listPresets(1)).some((preset) => preset.id === second.preset.id));
});

test('preset-extraction-service: AI 复核优先使用提取预设保存的招标正文', async () => {
  const requestJson = async () => AI_OUTPUT;
  const extracted = await runBlindCheckPresetExtraction(1, {
    source: 'file',
    fileName: '预设招标.docx',
    content: TENDER,
    requestJson,
  });
  const source: BlindCheckPresetSource | undefined = extracted.preset.source;
  assert.ok(source);
  // 技术方案里的招标文件内容改为另一份，复核应仍使用该预设保存的招标正文。
  await fs.writeFile(resolveWorkspacePath(1, 'technical-plan/tender.md'), '技术方案中另一份不同的招标文件。', 'utf8');
  const fakeOpenXml = {
    isAvailable: () => true,
    executablePath: '/fake/openxmlhelper',
    blindCheckInspect: async () => ({
      report: { summary: { high: 0, medium: 0, low: 0, total: 0 }, stats: {}, rule_errors: [], groups: [] },
      result: { ok: true } as never,
    }),
    blindCheckDump: async () => ({ report: { text: '[p1] 正文', images: [] }, result: { ok: true } as never }),
    blindCheckFix: async () => ({ report: {}, result: { ok: true } as never }),
    blindCheckEdit: async () => ({ report: {}, result: { ok: true } as never }),
  } as unknown as Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump' | 'blindCheckEdit'>;
  const inspected = await runBlindCheckInspection(1, { openXml: fakeOpenXml });
  assert.equal(inspected.result.status, 'success');
  let uploadedTender = '';
  const agent = {
    runTask: async (payload: AgentRunTaskPayload) => {
      uploadedTender = payload.files?.find((file) => file.path === '招标文件.md')?.content || '';
      const output = JSON.stringify({ summary: '核验通过', clauses: [], candidates: [], issues: [] });
      const validation = await payload.validateOutput?.({ output_content: output }, {} as never);
      return {
        success: true, task_id: 'task-review', title: payload.title || '', workspace_dir: '/tmp/fake',
        output_file: payload.output_file || '复核结果.json', output_content: output, assistant_text: '', diff: [],
        session_id: 's', retry_count: 0, retry_attempts: [], validation_result: validation,
      };
    },
  } as unknown as AgentService;
  const reviewed = await runBlindCheckAiReview(1, { deps: { openXml: fakeOpenXml, agentService: agent } });
  assert.equal(reviewed.review.status, 'success');
  assert.equal(reviewed.review.tenderName, '预设招标.docx');
  assert.equal(uploadedTender, TENDER);
  assert.equal((await loadState(1)).presetId, extracted.preset.id);
});
