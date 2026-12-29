import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Type } from 'typebox';
import type { AgentRunTaskPayload, AgentService } from '../agent/types';
import type { OpenXmlHelperService } from '../openxml/service';
import {
  buildFixItems,
  buildOpenItems,
  buildIssueList,
  fixScope,
  issueSummary,
  locationResolved,
  newProblemGroups,
  normalizeForMatch,
  parseDumpParagraphs,
  pendingSummary,
  reviewForResult,
  validateDispositionOutput,
  validateReviewOutput,
  verifyEvidence,
  type ReviewContext,
} from './review';
import { runBlindCheckReviewAgent } from './reviewAgent';
import { runBlindCheckFixAgent } from './fixAgent';
import { runBlindCheckAiReview, runBlindCheckFix, runBlindCheckInspection } from './service';
import { importFile, loadState, resolveWorkspacePath } from './store';
import { FIX_RULE_IDS, listBuiltinPresets } from './presets';
import type {
  BlindCheckDumpImage,
  BlindCheckFindingGroup,
  BlindCheckPreset,
  BlindCheckReview,
  BlindCheckReviewState,
} from './types';

let dataDir = '';
let oldDataDir: string | undefined;

before(async () => {
  oldDataDir = process.env.YIBIAO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-blind-review-test-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
});

after(async () => {
  if (oldDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = oldDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
});

const TENDER_TEXT = '技术暗标正文使用宋体四号字。技术标中不得出现投标人名称。图片画面不得出现徽标。';

function groups(): BlindCheckFindingGroup[] {
  return [
    {
      id: 'g0',
      ruleId: 'font.chinese',
      ruleTitle: '中文字体',
      category: 'font',
      severity: 'medium',
      message: '正文字体不符合要求',
      candidate: true,
      count: 2,
      samples: [],
      items: [
        { where: '正文第 1 段', text: '正文使用楷体', detail: '要求宋体', locator: 'p1' },
        { where: '正文第 2 段', text: '正文使用黑体', detail: '要求宋体', locator: 'p2' },
      ],
    },
    {
      id: 'g1',
      ruleId: 'privacy.keyword',
      ruleTitle: '敏感词',
      category: 'privacy',
      severity: 'high',
      message: '疑似出现投标人名称',
      candidate: true,
      count: 1,
      samples: [],
      items: [{ where: '正文第 3 段', text: '某建设公司', detail: '敏感词', locator: 'p3' }],
    },
    {
      id: 'g2',
      ruleId: 'page.margins',
      ruleTitle: '页边距',
      category: 'page',
      severity: 'low',
      message: '页边距不符合要求',
      count: 1,
      samples: [{ where: '全文', text: '上边距 3cm', detail: '要求 2.5cm', origin: '预设', hint: '改为 2.5cm' }],
    },
  ];
}

function reviewOutput(overrides: Partial<{ candidates: unknown[]; clauses: unknown[]; issues: unknown[] }> = {}): string {
  return JSON.stringify({
    summary: '程序问题逐条复核，补充了一处身份信息风险。',
    clauses: overrides.clauses ?? [
      { id: 'c1', requirement: '正文使用宋体四号字', basis: '技术暗标正文使用宋体四号字', status: 'pass', explanation: '抽检段落均为宋体四号。', issues: [] },
      { id: 'c2', requirement: '不得出现投标人名称', basis: '技术标中不得出现投标人名称', status: 'fail', explanation: '正文第 4 段出现单位名称。', issues: ['g1', 'a1'] },
      { id: 'c3', requirement: '图片画面不得出现徽标', basis: '图片画面不得出现徽标', status: 'unknown', explanation: '当前无法查看图片画面，需要人工核对。', issues: [] },
    ],
    candidates: overrides.candidates ?? [
      { id: 'g0#0', verdict: 'not_problem', reason: '该处是黑体标题，不按正文要求检查。' },
      { id: 'g0#1', verdict: 'problem', reason: '正文使用了黑体，应改为宋体。' },
      { id: 'g1', verdict: 'problem', reason: '正文中出现投标人名称。' },
    ],
    issues: overrides.issues ?? [
      {
        id: 'a1',
        title: '正文残留投标人名称',
        severity: 'high',
        category: 'privacy',
        basis: '技术标中不得出现投标人名称',
        detail: '正文第 4 段写有某建设公司。',
        suggestion: '删除单位名称或改为“投标人”。',
        locations: [{ target: 'p1', text: '正文使用楷体' }, { target: 'img1', text: '某建设公司', image_part: 'alt' }],
      },
    ],
  });
}

function contextWithTender(): ReviewContext {
  const dumpText = [
    '[p1] 正文使用楷体〔标题1〕',
    '[p2] 正文使用黑体',
    '[p3] 某建设公司',
    '[p4] 其他正文',
    '[img1] 图片',
  ].join('\n');
  return {
    groups: groups(),
    paragraphs: parseDumpParagraphs(dumpText),
    imageIds: new Set(['img1']),
    referenceText: TENDER_TEXT,
    hasTender: true,
    manualItems: [],
  };
}

function fakeAgent(runTask: (payload: AgentRunTaskPayload) => Promise<unknown>): AgentService {
  return { runTask } as unknown as AgentService;
}

function successResult(payload: AgentRunTaskPayload, outputContent: string, validationResult: unknown) {
  return {
    success: true,
    task_id: 'task-1',
    title: payload.title || '',
    workspace_dir: '/tmp/fake-agent',
    output_file: payload.output_file || '复核结果.json',
    output_content: outputContent,
    assistant_text: '',
    diff: [],
    session_id: 'session-1',
    retry_count: 0,
    retry_attempts: [],
    validation_result: validationResult,
  };
}

function presetForTest(): BlindCheckPreset {
  return listBuiltinPresets()[0];
}

test('review: dump 拆分、标注剔除与依据比对', () => {
  const paragraphs = parseDumpParagraphs('[p1] 正文〔标题1〕\n[p2] 第二段〔域：PAGE〕\n[t1] 表格\n[hdr1] 页眉\n[img1] 图片名');
  assert.equal(paragraphs.get('p1'), '正文');
  assert.equal(paragraphs.get('p2'), '第二段');
  assert.equal(paragraphs.get('t1'), '表格');
  assert.equal(paragraphs.get('hdr1'), '页眉');
  assert.equal(paragraphs.get('img1'), undefined);
  assert.equal(normalizeForMatch('正文 使用，宋体。'), '正文使用宋体');
  assert.equal(verifyEvidence('正文使用宋体四号字', normalizeForMatch(TENDER_TEXT)), true);
  assert.equal(verifyEvidence('正文使用楷体五号字', normalizeForMatch(TENDER_TEXT)), false);
});

test('review: 校验合法复核 JSON，并接受依据/摘录未核实的质量问题', () => {
  const valid = validateReviewOutput(reviewOutput(), contextWithTender());
  assert.ok(valid.value);
  assert.equal(valid.issues.filter((issue) => issue.severity === 'blocking').length, 0);
  assert.equal(valid.value?.verdicts['g0#0'].verdict, 'not_problem');
  assert.equal(valid.value?.verdicts.g1.verdict, 'problem');
  assert.equal(valid.value?.clauses.length, 3);

  const unverified = validateReviewOutput(reviewOutput({
    issues: [{
      id: 'a1',
      title: '摘录核对',
      severity: 'low',
      category: 'text',
      basis: '招标文件里没有的原文依据',
      detail: '说明',
      suggestion: '建议',
      locations: [{ target: 'p1', text: '这句不在第一段' }],
    }],
    clauses: [
      { id: 'c1', requirement: '依据未核实', basis: '同样找不到的依据', status: 'unknown', explanation: '需要人工确认', issues: [] },
    ],
  }), contextWithTender());
  assert.ok(unverified.value);
  const messages = unverified.issues.map((issue) => issue.message).join('\n');
  assert.match(messages, /basis/);
  assert.match(messages, /找不到/);
  assert.equal(unverified.value?.issues[0].basisUnverified, true);
  assert.equal(unverified.value?.issues[0].locations[0].unverified, true);
  assert.equal(unverified.value?.clauses[0].basisUnverified, true);
});

test('review: 缺候选结论、错误问题编号与不符合未关联问题均阻断', () => {
  const missing = validateReviewOutput(reviewOutput({ candidates: [] }), contextWithTender());
  assert.equal(missing.value, null);
  assert.ok(missing.issues.some((issue) => issue.severity === 'blocking' && issue.message.includes('还没有结论')));

  const badRef = validateReviewOutput(reviewOutput({
    clauses: [
      { id: 'c1', requirement: '不得出现投标人名称', basis: '技术标中不得出现投标人名称', status: 'fail', explanation: '不符合', issues: ['a99'] },
    ],
  }), contextWithTender());
  assert.equal(badRef.value, null);
  assert.ok(badRef.issues.some((issue) => issue.message.includes('问题编号不存在')));

  const noIssues = validateReviewOutput(reviewOutput({
    clauses: [
      { id: 'c1', requirement: '不得出现投标人名称', basis: '技术标中不得出现投标人名称', status: 'fail', explanation: '不符合', issues: [] },
    ],
  }), contextWithTender());
  assert.equal(noIssues.value, null);
  assert.ok(noIssues.issues.some((issue) => issue.message.includes('issues 里要列出')));

  const invalidJson = validateReviewOutput('{"summary":"缺字段"}', contextWithTender());
  assert.equal(invalidJson.value, null);
  assert.ok(invalidJson.issues.every((issue) => issue.severity === 'blocking'));
});

test('review: 候选判定过滤、补充问题、条款挂靠与需人工确认条款生成最终清单', () => {
  const parsed = validateReviewOutput(reviewOutput(), contextWithTender());
  assert.ok(parsed.value);
  const review = parsed.value as BlindCheckReview;
  const issues = buildIssueList(groups(), review);

  const g0 = issues.find((issue) => issue.id === 'g0');
  assert.ok(g0);
  assert.equal(g0?.count, 1);
  assert.equal(g0?.uncertain, false);
  assert.equal(g0?.occurrences.length, 1);
  assert.equal(g0?.occurrences[0].text, '正文使用黑体');
  assert.match(g0?.occurrences[0].notes[0] || '', /应改为宋体/);
  assert.equal(g0?.requirements.length, 0);

  const g1 = issues.find((issue) => issue.id === 'g1');
  assert.equal(g1?.requirements[0].text, '技术标中不得出现投标人名称');

  const ai = issues.find((issue) => issue.id === 'a1');
  assert.ok(ai);
  assert.equal(ai?.kind, 'ai');
  assert.equal(ai?.count, 2);
  assert.equal(ai?.occurrences[0].where, 'p1');
  assert.match(ai?.occurrences[1].where || '', /图片名称或替代文字/);
  assert.equal(ai?.requirements.length, 1);

  const clauseUnknown = issues.find((issue) => issue.id === 'c3');
  assert.ok(clauseUnknown);
  assert.equal(clauseUnknown?.kind, 'clause');
  assert.equal(clauseUnknown?.category, 'other');
  assert.equal(clauseUnknown?.uncertain, true);
  assert.equal(issues.some((issue) => issue.id === 'c1'), false);
  assert.equal(issues.some((issue) => issue.id === 'c2'), false);
  assert.deepEqual(issueSummary(issues), { high: 3, medium: 1, low: 2, total: 6 });

  const base = buildIssueList(groups(), null);
  assert.equal(base.length, 3);
  assert.deepEqual(base.reduce((sum, issue) => sum + issue.count, 0), 4);
  assert.equal(issueSummary(base).total, 4);
});

test('review: 成功复核只在签名一致时生效', () => {
  const review = validateReviewOutput(reviewOutput(), contextWithTender()).value;
  const state: BlindCheckReviewState = { status: 'success', inputSignature: 'sig-1', review };
  assert.ok(reviewForResult({ inputSignature: 'sig-1' }, state));
  assert.equal(reviewForResult({ inputSignature: 'sig-2' }, state), null);
  assert.equal(reviewForResult({ inputSignature: 'sig-1' }, { ...state, status: 'error' }), null);
});

test('fix-review: 处理结果校验与修复范围筛选', () => {
  const parsed = validateReviewOutput(reviewOutput(), contextWithTender());
  assert.ok(parsed.value);
  const review = parsed.value as BlindCheckReview;
  const fixableRules = new Set(FIX_RULE_IDS);
  const afterGroups = groups().filter((group) => group.ruleId !== 'page.margins');
  const openItems = buildOpenItems({
    checkGroups: groups(),
    review,
    afterGroups,
    fixRules: ['page.margins', 'font.chinese'],
    fixableRules,
  });
  assert.deepEqual(openItems.map((item) => item.id), ['g0', 'g1', 'a1']);
  assert.equal(openItems.find((item) => item.id === 'g0')?.remaining, 1);
  assert.equal(openItems.find((item) => item.id === 'g0')?.verdicts?.[0].verdict, 'not_problem');
  assert.equal(openItems.find((item) => item.id === 'g1')?.locations?.[0].target, 'p3');

  const valid = validateDispositionOutput(JSON.stringify({
    summary: '已修改身份信息，其余留给人工。',
    items: [
      { id: 'g0', action: 'fixed', reason: '', suggestion: '' },
      { id: 'g1', action: 'manual', reason: '需要投标人确认', suggestion: '在 Word 中删除单位名称。' },
      { id: 'a1', action: 'fixed', reason: '', suggestion: '' },
    ],
    clauses: [{ id: 'c2', status: 'pass', explanation: '复核后已符合要求。' }],
  }), { openItems, clauses: review.clauses });
  assert.ok(valid.value);
  assert.equal(valid.value?.items.length, 3);

  const missing = validateDispositionOutput(JSON.stringify({
    summary: '缺项', items: [{ id: 'g0', action: 'fixed', reason: '', suggestion: '' }], clauses: [],
  }), { openItems, clauses: review.clauses });
  assert.equal(missing.value, null);
  assert.ok(missing.issues.some((issue) => issue.message.includes('还没有处理结论')));

  const invalid = validateDispositionOutput(JSON.stringify({
    summary: '错误',
    items: [
      { id: 'g0', action: 'fixed', reason: '', suggestion: '' },
      { id: 'g0', action: 'manual', reason: '重复', suggestion: '重复' },
      { id: 'g9', action: 'fixed', reason: '', suggestion: '' },
      { id: 'g1', action: 'manual', reason: '', suggestion: '' },
      { id: 'a1', action: 'fixed', reason: '', suggestion: '' },
    ],
    clauses: [{ id: 'c99', status: 'pass', explanation: '不存在' }],
  }), { openItems, clauses: review.clauses });
  assert.equal(invalid.value, null);
  const messages = invalid.issues.map((issue) => issue.message).join('\n');
  assert.match(messages, /g0 重复/);
  assert.match(messages, /g9 不在待处理问题里/);
  assert.match(messages, /g1 留给人工处理/);
  assert.match(messages, /条款编号不存在：c99/);

  const issues = buildIssueList(groups(), review);
  const programOnly = fixScope(issues, { fixRules: ['page.margins', 'font.chinese'], fixableRules, ai: false });
  assert.deepEqual(programOnly.map((issue) => issue.id), ['g0', 'g2']);
  const withAi = fixScope(issues, { fixRules: ['page.margins', 'font.chinese'], fixableRules, ai: true });
  assert.deepEqual(withAi.map((issue) => issue.id), ['g1', 'a1', 'g0', 'g2', 'c3']);
});

test('fix-review: 新问题检测与逐条对账以复查结果为准', () => {
  const parsed = validateReviewOutput(reviewOutput(), contextWithTender());
  assert.ok(parsed.value);
  const review = parsed.value as BlindCheckReview;
  const issues = buildIssueList(groups(), review);
  const base = groups();
  const finalGroups: BlindCheckFindingGroup[] = [
    { ...base[0], count: 1 },
    {
      id: 'g9', ruleId: 'font.size', ruleTitle: '字号', category: 'font', severity: 'low', message: '字号不符合要求', count: 1,
      samples: [{ where: '正文第 9 段', text: '小字', detail: '要求四号', origin: '', hint: '改为四号' }],
    },
  ];
  const added = newProblemGroups(base, finalGroups);
  assert.equal(added.length, 1);
  assert.equal(added[0].ruleId, 'font.size');
  assert.equal(added[0].count, 1);

  const reviewImages = [{ id: 'img1', part: 'word/media/image1.png', description: '某建设公司' }];
  const finalImages = [{ id: 'img1', part: 'word/media/image1.png', description: '某建设公司' }];
  assert.equal(locationResolved({ target: 'p1', text: '正文使用楷体' }, '正文使用宋体正文使用黑体某建设公司', reviewImages, finalImages), true);
  assert.equal(locationResolved({ target: 'img1', text: '某建设公司', image_part: 'alt' }, 'x', reviewImages, finalImages), false);
  assert.equal(locationResolved({ target: 'img1', text: '某建设公司', image_part: 'content' }, 'x', [], []), false);
  assert.equal(locationResolved({ target: 'p1', text: '正文使用楷体', unverified: true }, '正文使用宋体', [], []), false);

  const dispositions = new Map([
    ['g1', { id: 'g1', action: 'manual', reason: '需要人工确认', suggestion: '人工删除单位名称' }],
    ['a1', { id: 'a1', action: 'fixed', reason: '', suggestion: '' }],
  ]);
  const items = buildFixItems({
    scope: issues,
    checkGroups: base,
    review,
    finalGroups,
    newGroups: added,
    dispositions,
    edits: [{ issue: 'a1', op: 'replace', target: 'p1', before: '正文使用楷体', after: '正文使用宋体' }],
    refreshedClauses: [{ id: 'c3', status: 'pass', explanation: '已确认图片无徽标。' }],
    finalDumpText: '正文使用宋体正文使用黑体某建设公司',
    reviewImages,
    finalImages,
  });
  const byId = new Map(items.map((item) => [item.id, item]));
  assert.equal(byId.get('g0')?.pending, 0);
  assert.equal(byId.get('g1')?.pending, 0);
  assert.equal(byId.get('g2')?.pending, 0);
  assert.equal(byId.get('a1')?.pending, 1);
  assert.equal(byId.get('a1')?.fixed, 1);
  assert.match(byId.get('a1')?.reason || '', /已尝试修改，复查仍有 1 处/);
  assert.equal(byId.get('a1')?.edits[0].after, '正文使用宋体');
  assert.equal(byId.get('c3')?.pending, 0);
  const newItem = items.find((item) => item.isNew);
  assert.equal(newItem?.id, 'n0');
  assert.equal(newItem?.pending, 1);
  assert.deepEqual(pendingSummary(items), { high: 1, medium: 0, low: 1, total: 2 });

  const unavailable = buildFixItems({
    scope: issues,
    checkGroups: base,
    review,
    finalGroups: base,
    newGroups: [],
    unavailable: 'Agent 超时',
    finalDumpText: '正文使用楷体正文使用黑体某建设公司',
    reviewImages,
    finalImages: reviewImages,
  });
  assert.ok(unavailable.find((item) => item.id === 'a1')?.reason.includes('Agent 超时'));
});

test('reviewAgent: 生成材料文件并通过 validateOutput 校验复核结果', async () => {
  const output = reviewOutput();
  let captured: AgentRunTaskPayload | null = null;
  const agent = fakeAgent(async (payload) => {
    captured = payload;
    const validation = payload.validateOutput?.({ output_content: output }, {} as never);
    return successResult(payload, output, validation);
  });
  const result = await runBlindCheckReviewAgent({
    groups: groups(),
    dump: { text: '[p1] 正文使用楷体〔标题1〕\n[p2] 正文使用黑体\n[p3] 某建设公司\n[img1] 图片', images: [{ id: 'img1', part: 'word/media/image1.png' }] },
    preset: presetForTest(),
    tenderText: TENDER_TEXT,
    tenderName: '招标文件.docx',
    projectName: '复核测试项目',
    pageCount: 12,
    agentService: agent,
  });
  assert.ok(captured);
  const payload = captured as AgentRunTaskPayload;
  const files = payload.files || [];
  assert.deepEqual(files.map((file) => file.path).sort(), ['格式要求.json', '标书正文.txt', '程序检查结果.json', '招标文件.md'].sort());
  assert.match(payload.prompt || '', /12 页/);
  assert.match(payload.prompt || '', /复核测试项目/);
  assert.equal(payload.output_file, '复核结果.json');
  assert.equal(payload.timeout_ms, 12 * 60 * 1000);
  assert.equal(payload.max_retries, 1);
  assert.equal(result.review.hasTender, true);
  assert.equal(result.review.tenderName, '招标文件.docx');
  assert.equal(result.review.summary, '程序问题逐条复核，补充了一处身份信息风险。');
});

test('reviewAgent: 无招标文件时提示按预设复核，阻塞错误由 validateOutput 抛给 Agent', async () => {
  const output = reviewOutput();
  const agent = fakeAgent(async (payload) => {
    assert.equal(payload.files?.some((file) => file.path === '招标文件.md'), false);
    assert.match(payload.prompt || '', /本次没有招标文件全文/);
    assert.throws(() => payload.validateOutput?.({ output_content: reviewOutput({ candidates: [] }) }, {} as never), /还没有结论/);
    const validation = payload.validateOutput?.({ output_content: output }, {} as never);
    return successResult(payload, output, validation);
  });
  const result = await runBlindCheckReviewAgent({
    groups: groups(),
    dump: { text: '[p1] 正文使用楷体\n[p2] 正文使用黑体\n[p3] 某建设公司' },
    preset: { ...presetForTest(), source: undefined },
    tenderText: '',
    tenderName: '测试标书.docx',
    agentService: agent,
  });
  assert.equal(result.review.hasTender, false);
});

test('fixAgent: 通过动态工具修改副本、复查并提交处理结果', async () => {
  const parsed = validateReviewOutput(reviewOutput(), contextWithTender());
  assert.ok(parsed.value);
  const review = parsed.value as BlindCheckReview;
  const agentWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-fix-agent-test-'));
  let dumpText = '[p1] 正文使用楷体〔标题1〕\n[p2] 正文使用黑体\n[p3] 某建设公司\n[img1] 图片';
  const dumpImages = [{ id: 'img1', part: 'word/media/image1.png', description: '某建设公司' }];
  const fakeInspect = async () => ({
    report: {
      summary: dumpText.includes('某建设公司') ? { high: 1, medium: 0, low: 0, total: 1 } : { high: 0, medium: 0, low: 0, total: 0 },
      stats: { paragraphs: 4, tables: 0, images: 1, rules_checked: 12, duration_ms: 20 },
      rule_errors: [],
      groups: dumpText.includes('某建设公司') ? [{
        rule_id: 'privacy.keyword', rule_title: '敏感词', category: 'privacy', severity: 'high',
        message: '疑似出现投标人名称', candidate: true, count: 1, samples: [],
        items: [{ where: '正文第 3 段', text: '某建设公司', detail: '敏感词', locator: 'p3' }],
      }] : [],
    },
    result: { ok: true } as never,
  });
  const fakeEdit = async (_workspaceDir: string, request: Record<string, unknown>) => {
    const edits = request.edits as Array<{ target: string; find: string; replace: string; op: string }>;
    const results = edits.map((edit, index) => {
      const line = dumpText.split('\n').find((item) => item.startsWith(`[${edit.target}] `));
      if (!line || edit.op !== 'replace' || !line.includes(edit.find)) {
        return { index, ok: false, message: '找不到要替换的文字', before: '', after: '' };
      }
      const next = line.replace(edit.find, edit.replace);
      dumpText = dumpText.replace(line, next);
      return { index, ok: true, message: '已替换', before: edit.find, after: edit.replace };
    });
    return {
      report: {
        applied: results.filter((item) => item.ok).length,
        results,
        validation: { checked: true, skipped_reason: '', original_errors: 0, fixed_errors: 0 },
        dump: { text: dumpText, images: dumpImages },
      },
      result: { ok: true } as never,
    };
  };
  const fakeOpenXml = {
    blindCheckInspect: fakeInspect,
    blindCheckEdit: fakeEdit,
  } as unknown as Pick<OpenXmlHelperService, 'blindCheckInspect' | 'blindCheckEdit'>;

  let captured: AgentRunTaskPayload | null = null;
  const agent = fakeAgent(async (payload) => {
    captured = payload;
    {
      const paths = (payload.files || []).map((file) => file.path);
      for (const wanted of ['待处理问题.json', '修复后标书正文.txt', '修复后检查结果.json', '复核结论.json', '格式要求.json']) {
        assert.ok(paths.includes(wanted), `缺少材料 ${wanted}`);
      }
    }
    assert.match(payload.prompt || '', /apply-edits/);
    assert.match(payload.prompt || '', /无法查看图片画面/);
    await fs.mkdir(agentWorkspace, { recursive: true });
    for (const file of payload.files || []) await fs.writeFile(path.join(agentWorkspace, file.path), file.content, 'utf8');
    const tools = payload.create_tools?.({ Type: Type as never, workspaceDir: agentWorkspace }) || [];
    const apply = tools.find((tool) => tool.name === 'apply-edits') as { execute(callId: string, params: unknown): Promise<unknown> } | undefined;
    const recheck = tools.find((tool) => tool.name === 'recheck') as { execute(callId: string, params: unknown): Promise<unknown> } | undefined;
    assert.ok(apply);
    assert.ok(recheck);
    const applied = await apply.execute('tool-1', {
      edits: [
        { issue: 'g1', op: 'replace', target: 'p3', find: '某建设公司', replace: '投标人' },
        { issue: 'a1', op: 'replace', target: 'p1', find: '正文使用楷体', replace: '正文使用宋体' },
      ],
    }) as { details?: { applied?: number } };
    assert.equal(applied.details?.applied, 2);
    const checked = await recheck.execute('tool-2', {}) as { details?: { newProblems?: unknown[] } };
    assert.equal(checked.details?.newProblems?.length, 0);
    assert.match(await fs.readFile(path.join(agentWorkspace, '修复后标书正文.txt'), 'utf8'), /投标人/);
    const disposition = {
      summary: '已删除投标人名称，标点问题在前一轮程序修复中已处理。',
      items: [
        { id: 'g1', action: 'fixed', reason: '', suggestion: '' },
        { id: 'a1', action: 'fixed', reason: '', suggestion: '' },
      ],
      clauses: [{ id: 'c2', status: 'pass', explanation: '修复副本中已无投标人名称。' }],
    };
    const validation = await payload.validateOutput?.({ output_content: JSON.stringify(disposition) }, {} as never);
    return successResult(payload, JSON.stringify(disposition), validation);
  });

  const result = await runBlindCheckFixAgent({
    projectWorkspaceDir: dataDir,
    sourceRel: 'source.docx',
    outputRel: 'fixed.docx',
    profile: presetForTest().profile,
    preset: presetForTest(),
    sensitiveWords: [],
    headingFallback: true,
    imageFacts: [],
    checkGroups: groups(),
    review,
    afterGroups: [groups()[0], groups()[1]],
    fixRules: ['page.margins'],
    fixableRules: new Set(FIX_RULE_IDS),
    fixedDump: { text: dumpText, images: dumpImages },
    reviewImages: dumpImages,
    tenderText: TENDER_TEXT,
    openXml: fakeOpenXml,
    agentService: agent,
  });
  assert.ok(captured);
  assert.equal(result.skipped, false);
  assert.equal(result.error, undefined);
  assert.equal(result.disposition?.items.length, 2);
  assert.equal(result.edits.length, 2);
  assert.match(result.finalDump?.text || '', /投标人/);
  assert.equal(result.finalDump?.images?.[0].description, '某建设公司');
  await fs.rm(agentWorkspace, { recursive: true, force: true });
});

test('fixAgent: 修改后出现新问题时 validateOutput 阻塞并回报错误', async () => {
  const parsed = validateReviewOutput(reviewOutput(), contextWithTender());
  assert.ok(parsed.value);
  const review = parsed.value as BlindCheckReview;
  const fakeOpenXml = {
    blindCheckInspect: async () => ({
      report: {
        summary: { high: 0, medium: 1, low: 0, total: 1 },
        stats: { paragraphs: 4, tables: 0, images: 0, rules_checked: 12, duration_ms: 20 },
        rule_errors: [],
        groups: [{
          rule_id: 'font.size', rule_title: '字号', category: 'font', severity: 'medium',
          message: '修改后新出现的字号问题', count: 1,
          samples: [{ where: '正文第 9 段', text: '小字', detail: '要求四号', origin: '', hint: '改为四号' }],
        }],
      },
      result: { ok: true } as never,
    }),
    blindCheckEdit: async () => ({ report: {}, result: { ok: true } as never }),
  } as unknown as Pick<OpenXmlHelperService, 'blindCheckInspect' | 'blindCheckEdit'>;
  let caught = '';
  const agent = fakeAgent(async (payload) => {
    try {
      await payload.validateOutput?.({
        output_content: JSON.stringify({
          summary: '测试', items: [
            { id: 'g1', action: 'manual', reason: '需要确认', suggestion: '人工查看' },
            { id: 'a1', action: 'manual', reason: '需要确认', suggestion: '人工查看' },
          ], clauses: [],
        }),
      }, {} as never);
    } catch (error) {
      caught = error instanceof Error ? error.message : String(error);
      throw error;
    }
    return successResult(payload, '{}', null);
  });
  const result = await runBlindCheckFixAgent({
    projectWorkspaceDir: dataDir,
    sourceRel: 'source.docx',
    outputRel: 'fixed.docx',
    profile: presetForTest().profile,
    preset: presetForTest(),
    sensitiveWords: [],
    headingFallback: true,
    imageFacts: [],
    checkGroups: groups(),
    review,
    afterGroups: [groups()[0], groups()[1]],
    fixRules: ['page.margins'],
    fixableRules: new Set(FIX_RULE_IDS),
    fixedDump: { text: '[p1] 正文使用楷体\n[p2] 正文使用黑体\n[p3] 某建设公司', images: [] },
    openXml: fakeOpenXml,
    agentService: agent,
  });
  assert.match(caught, /修改后新出现：修改后新出现的字号问题/);
  assert.match(result.error || '', /修改后新出现/);
});

function fakeOpenXml(dumpText: string): Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump' | 'blindCheckEdit'> {
  return {
    isAvailable: () => true,
    executablePath: '/fake/openxmlhelper',
    blindCheckInspect: async () => ({
      report: {
        summary: { high: 1, medium: 2, low: 0, total: 3 },
        stats: { paragraphs: 3, tables: 0, images: 1, rules_checked: 10, duration_ms: 20 },
        rule_errors: [],
        groups: [
          { rule_id: 'font.chinese', rule_title: '中文字体', category: 'font', severity: 'medium', message: '正文字体不符合要求', candidate: true, count: 2, samples: [], items: [{ where: '正文第 1 段', text: '正文使用楷体', detail: '要求宋体', locator: 'p1' }, { where: '正文第 2 段', text: '正文使用黑体', detail: '要求宋体', locator: 'p2' }] },
          { rule_id: 'privacy.keyword', rule_title: '敏感词', category: 'privacy', severity: 'high', message: '疑似出现投标人名称', candidate: true, count: 1, samples: [], items: [{ where: '正文第 3 段', text: '某建设公司', detail: '敏感词', locator: 'p3' }] },
          { rule_id: 'page.margins', rule_title: '页边距', category: 'page', severity: 'low', message: '页边距不符合要求', count: 1, samples: [{ where: '全文', text: '上边距 3cm', detail: '要求 2.5cm', origin: '预设', hint: '改为 2.5cm' }] },
        ],
      },
      result: { ok: true } as never,
    }),
    blindCheckDump: async () => ({ report: { text: dumpText, images: [{ id: 'img1', part: 'word/media/image1.png' }] }, result: { ok: true } as never }),
    blindCheckFix: async () => ({ report: {}, result: { ok: true } as never }),
    blindCheckEdit: async () => ({ report: {}, result: { ok: true } as never }),
  };
}

test('service: AI 复核保存结果与最终问题清单，Agent 失败时记录错误', async () => {
  const docx = Buffer.from('PK\u0003\u0004review-service-docx-content');
  await importFile(1, 'review.docx', docx);
  const dumpText = '[p1] 正文使用楷体〔标题1〕\n[p2] 正文使用黑体\n[p3] 某建设公司\n[p4] 其他正文\n[img1] 图片';
  const openXml = fakeOpenXml(dumpText);
  const inspected = await runBlindCheckInspection(1, { openXml });
  assert.equal(inspected.result.status, 'success');
  assert.equal(inspected.result.summary?.total, 3);
  const tenderPath = resolveWorkspacePath(1, 'technical-plan/tender.md');
  await fs.mkdir(path.dirname(tenderPath), { recursive: true });
  await fs.writeFile(tenderPath, TENDER_TEXT, 'utf8');

  const output = reviewOutput();
  let calls = 0;
  const agent = fakeAgent(async (payload) => {
    calls += 1;
    assert.ok(payload.files?.some((file) => file.path === '招标文件.md'));
    assert.match(payload.files?.find((file) => file.path === '程序检查结果.json')?.content || '', /页边距不符合要求/);
    assert.match(payload.files?.find((file) => file.path === '标书正文.txt')?.content || '', /p1/);
    const validation = payload.validateOutput?.({ output_content: output }, {} as never);
    return successResult(payload, output, validation);
  });
  const reviewed = await runBlindCheckAiReview(1, {
    projectName: '复核测试项目',
    deps: { openXml, agentService: agent },
  });
  assert.equal(calls, 1);
  assert.equal(reviewed.review.status, 'success');
  assert.equal(reviewed.review.inputSignature, reviewed.currentSignature);
  assert.ok(reviewed.review.review);
  assert.equal(reviewed.issues.some((issue) => issue.id === 'a1' && issue.kind === 'ai'), true);
  assert.deepEqual(issueSummary(reviewed.issues), { high: 3, medium: 1, low: 2, total: 6 });
  assert.equal(reviewForResult(reviewed.result, reviewed.review)?.summary, reviewed.review.review?.summary);

  const busyAgent = fakeAgent(async () => ({ success: false, status: 'busy', skipped: true, message: 'agent busy' }));
  const failed = await runBlindCheckAiReview(1, { deps: { openXml, agentService: busyAgent } });
  assert.equal(failed.review.status, 'error');
  assert.match(failed.review.error || '', /正在处理其他任务/);
  assert.equal(failed.review.review, null);
  assert.equal(failed.issues.length, 3);

  const state = await loadState(1);
  assert.equal(state.review.status, 'error');
});

test('service: 程序修复 + AI 文字级修复完成修改、复查与逐条对账', async () => {
  const docx = Buffer.from('PK\u0003\u0004fix-service-docx-content');
  await importFile(3, 'fix.docx', docx);
  let docText = '[p1] 正文使用楷体〔标题1〕\n[p2] 正文使用黑体\n[p3] 某建设公司\n[p4] 其他正文\n[img1] 图片';
  const dumpImages: BlindCheckDumpImage[] = [{ id: 'img1', part: 'word/media/image1.png', description: '某建设公司' }];
  let programFixed = false;
  const rawGroups = groups().map((group) => ({
    rule_id: group.ruleId,
    rule_title: group.ruleTitle,
    category: group.category,
    severity: group.severity,
    message: group.message,
    candidate: group.candidate,
    count: group.count,
    samples: group.samples.map((sample) => ({ where: sample.where, text: sample.text, detail: sample.detail, origin: sample.origin, hint: sample.hint })),
    items: (group.items || []).map((item) => ({ where: item.where, text: item.text, detail: item.detail, locator: item.locator })),
  }));
  const currentGroups = () => rawGroups
    .filter((group) => group.rule_id !== 'page.margins' || !programFixed)
    .filter((group) => group.rule_id !== 'privacy.keyword' || docText.includes('某建设公司'));
  const summarize = (raw: ReturnType<typeof currentGroups>) => {
    const summary = { high: 0, medium: 0, low: 0, total: 0 };
    for (const group of raw) {
      if (group.severity === 'high') summary.high += group.count;
      else if (group.severity === 'medium') summary.medium += group.count;
      else summary.low += group.count;
      summary.total += group.count;
    }
    return summary;
  };
  const fakeFixService = {
    isAvailable: () => true,
    executablePath: '/fake/openxmlhelper',
    blindCheckInspect: async () => {
      const list = currentGroups();
      return {
        report: {
          summary: summarize(list),
          stats: { paragraphs: 4, tables: 0, images: 1, rules_checked: 12, duration_ms: 20 },
          rule_errors: [],
          groups: list,
        },
        result: { ok: true } as never,
      };
    },
    blindCheckFix: async (_workspaceDir: string, request: Record<string, unknown>) => {
      const output = String(request.output || '');
      await fs.writeFile(resolveWorkspacePath(3, output), Buffer.from('PKfixed'));
      programFixed = true;
      const list = currentGroups();
      return {
        report: {
          output,
          source_bytes: docx.length,
          output_bytes: 7,
          fixes: { 'page.margins': 1 },
          notes: ['页边距已修改'],
          validation: { checked: true, skipped_reason: '', original_errors: 0, fixed_errors: 0 },
          heading_fallback: true,
          after: {
            summary: summarize(list),
            stats: { paragraphs: 4, tables: 0, images: 1, rules_checked: 12, duration_ms: 20 },
            rule_errors: [],
            groups: list,
          },
        },
        result: { ok: true } as never,
      };
    },
    blindCheckDump: async () => ({ report: { text: docText, images: dumpImages }, result: { ok: true } as never }),
    blindCheckEdit: async (_workspaceDir: string, request: Record<string, unknown>) => {
      const list = request.edits as Array<{ op: string; target: string; find?: string; replace?: string }>;
      const results = list.map((edit, index) => {
        if (edit.op === 'clear_image_alt') {
          const image = dumpImages.find((item) => item.id === edit.target);
          if (!image) return { index, ok: false, message: '找不到图片', before: '', after: '' };
          const before = image.description || '';
          image.description = '';
          image.name = '';
          image.title = '';
          return { index, ok: true, message: '已清除替代文字', before, after: '' };
        }
        const line = docText.split('\n').find((item) => item.startsWith(`[${edit.target}] `));
        if (!line || edit.op !== 'replace' || !edit.find || !line.includes(edit.find)) {
          return { index, ok: false, message: '找不到要替换的文字', before: '', after: '' };
        }
        const next = line.replace(edit.find, edit.replace || '');
        docText = docText.replace(line, next);
        return { index, ok: true, message: '已替换', before: edit.find, after: edit.replace || '' };
      });
      return {
        report: {
          applied: results.filter((item) => item.ok).length,
          results,
          validation: { checked: true, skipped_reason: '', original_errors: 0, fixed_errors: 0 },
          dump: { text: docText, images: dumpImages },
        },
        result: { ok: true } as never,
      };
    },
  } as unknown as Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump' | 'blindCheckEdit'>;

  const inspected = await runBlindCheckInspection(3, { openXml: fakeFixService });
  assert.equal(inspected.result.status, 'success');
  assert.deepEqual(inspected.result.summary, { high: 1, medium: 2, low: 1, total: 4 });
  const reviewAgent = fakeAgent(async (payload) => {
    const output = reviewOutput();
    const validation = await payload.validateOutput?.({ output_content: output }, {} as never);
    return successResult(payload, output, validation as never);
  });
  await assert.rejects(
    () => runBlindCheckFix(3, { fixRules: ['page.margins'], ai: true, deps: { openXml: fakeFixService, agentService: reviewAgent } }),
    /请先完成当前文件和格式预设的 AI 复核/,
  );
  const reviewed = await runBlindCheckAiReview(3, { projectName: 'AI 修复验证', deps: { openXml: fakeFixService, agentService: reviewAgent } });
  assert.equal(reviewed.review.status, 'success');
  assert.equal(reviewed.review.images?.length, 1);

  let fixAgentPayload: AgentRunTaskPayload | null = null;
  const fixAgent = fakeAgent(async (payload) => {
    fixAgentPayload = payload;
    const agentWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-fix-service-agent-'));
    for (const file of payload.files || []) await fs.writeFile(path.join(agentWorkspace, file.path), file.content, 'utf8');
    const openItems = JSON.parse((payload.files || []).find((file) => file.path === '待处理问题.json')?.content || '[]') as Array<{ id: string }>;
    assert.deepEqual(openItems.map((item) => item.id), ['g1', 'a1']);
    const tools = payload.create_tools?.({ Type: Type as never, workspaceDir: agentWorkspace }) || [];
    const apply = tools.find((tool) => tool.name === 'apply-edits') as unknown as { execute(callId: string, params: unknown): Promise<unknown> };
    const recheck = tools.find((tool) => tool.name === 'recheck') as unknown as { execute(callId: string, params: unknown): Promise<unknown> };
    const applied = await apply.execute('tool-1', {
      edits: [
        { issue: 'g1', op: 'replace', target: 'p3', find: '某建设公司', replace: '投标人' },
        { issue: 'a1', op: 'replace', target: 'p1', find: '正文使用楷体', replace: '正文使用宋体' },
        { issue: 'a1', op: 'clear_image_alt', target: 'img1' },
      ],
    }) as { details?: { applied?: number } };
    assert.equal(applied.details?.applied, 3);
    const checked = await recheck.execute('tool-2', {}) as { details?: { newProblems?: unknown[] } };
    assert.equal(checked.details?.newProblems?.length, 0);
    const disposition = {
      summary: '已删除投标人名称并清除图片替代文字。',
      items: [
        { id: 'g1', action: 'fixed', reason: '', suggestion: '' },
        { id: 'a1', action: 'fixed', reason: '', suggestion: '' },
      ],
      clauses: [
        { id: 'c2', status: 'pass', explanation: '修复副本中已无投标人名称。' },
        { id: 'c3', status: 'pass', explanation: '图片替代文字中的单位名称已清除。' },
      ],
    };
    const validation = await payload.validateOutput?.({ output_content: JSON.stringify(disposition) }, {} as never);
    await fs.rm(agentWorkspace, { recursive: true, force: true });
    return successResult(payload, JSON.stringify(disposition), validation as never);
  });
  const fixed = await runBlindCheckFix(3, {
    fixRules: ['page.margins'],
    ai: true,
    deps: { openXml: fakeFixService, agentService: fixAgent },
  });
  assert.ok(fixAgentPayload);
  assert.equal(fixed.fixResult.status, 'success');
  assert.equal(fixed.fixResult.agent?.status, 'success');
  assert.equal(fixed.fixResult.agent?.edits?.length, 3);
  assert.equal(fixed.fixResult.beforeSummary?.total, 5);
  assert.deepEqual(fixed.fixResult.afterSummary, { high: 0, medium: 0, low: 0, total: 0 });
  assert.equal(fixed.fixResult.items?.length, 4);
  const fixedById = new Map((fixed.fixResult.items || []).map((item) => [item.id, item]));
  assert.equal(fixedById.get('g1')?.fixed, 1);
  assert.equal(fixedById.get('g2')?.fixed, 1);
  assert.equal(fixedById.get('a1')?.fixed, 2);
  assert.equal(fixedById.get('c3')?.pending, 0);
  assert.equal(fixedById.get('a1')?.edits.length, 2);
  assert.equal(fixed.fixResult.fixes?.['page.margins'], 1);
  assert.equal(fixed.fixResult.groups.length, 1);
  assert.equal(fixed.fixResult.disposition?.items.length, 2);
  const dispositionPath = resolveWorkspacePath(3, fixed.fixResult.dispositionPath || '');
  const savedDisposition = JSON.parse(await fs.readFile(dispositionPath, 'utf8'));
  assert.deepEqual(savedDisposition, fixed.fixResult.disposition);
  assert.equal(fixed.review.review?.clauses.find((clause) => clause.id === 'c2')?.status, 'pass');
  assert.equal(fixed.review.review?.clauses.find((clause) => clause.id === 'c3')?.status, 'pass');
  const outputPath = resolveWorkspacePath(3, fixed.fixResult.outputPath || '');
  assert.equal((await fs.stat(outputPath)).isFile(), true);
  assert.match(docText, /投标人/);
  assert.equal(dumpImages[0].description, '');
  assert.equal(fixed.fixAiEnabled, true);
});
