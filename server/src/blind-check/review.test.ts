import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { AgentRunTaskPayload, AgentService } from '../agent/types';
import type { OpenXmlHelperService } from '../openxml/service';
import {
  buildIssueList,
  issueSummary,
  normalizeForMatch,
  parseDumpParagraphs,
  reviewForResult,
  validateReviewOutput,
  verifyEvidence,
  type ReviewContext,
} from './review';
import { runBlindCheckReviewAgent } from './reviewAgent';
import { runBlindCheckAiReview, runBlindCheckInspection } from './service';
import { importFile, loadState, resolveWorkspacePath } from './store';
import { listBuiltinPresets } from './presets';
import type {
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

function fakeOpenXml(dumpText: string): Pick<OpenXmlHelperService, 'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump'> {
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
