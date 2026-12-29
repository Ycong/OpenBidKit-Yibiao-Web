import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildLocalClassification,
  classifyBidTemplate,
  expandTemplateClassification,
  groupTemplateBlocks,
  mergeTemplateClassifications,
  normalizeTemplateClassification,
  repairBidTemplateClassification,
  type BidTemplateCandidate,
  type BidTemplateChapterMeta,
  type BidTemplateClassification,
} from './bidTemplateClassification';
import {
  buildBidTemplateClassificationMessages,
  buildSlotClassificationGuide,
  splitTemplateTextByChapter,
} from './bidTemplatePrompt';

const chapters: BidTemplateChapterMeta[] = [
  { id: '1', title: '投标函', auto_fill: false, start_block: 0, end_block: 3 },
  { id: '2', title: '资格证明文件', auto_fill: true, start_block: 3, end_block: 8 },
  { id: '9', title: '评分页码检索表', auto_fill: false, rule_page: true, start_block: 8, end_block: 10 },
];

const candidates: BidTemplateCandidate[] = [
  { candidate_id: 'c1', kind: 'underlined-space', suggested_name: '投标人名称', chapter_id: '2' },
  { candidate_id: 'c2', kind: 'underlined-space', suggested_name: '投标人名称', chapter_id: '2' },
  { candidate_id: 'c3', kind: 'checkbox-group', suggested_name: '投标方式', chapter_id: '2', options: ['独立法人', '联合体'] },
  { candidate_id: 'c4', kind: 'text-placeholder', suggested_name: '项目名称', chapter_id: '1' },
  { candidate_id: 'c20', kind: 'attachment-slot', suggested_name: '营业执照', chapter_id: '2' },
  { candidate_id: 'c10', kind: 'empty-table-cell', suggested_name: '评分项', chapter_id: '9', table_id: 't9', row_number: 2, column_number: 1 },
  { candidate_id: 'c11', kind: 'empty-table-cell', suggested_name: '页码', chapter_id: '9', table_id: 't9', row_number: 2, column_number: 2 },
];

const templateText = [
  '投标模版正文：每行一个段落。',
  '',
  '【章节 1：投标函】默认标题段：b0 投标函',
  'b0  投标函',
  'b1  项目名称：〔c4〕',
  '',
  '【章节 2：资格证明文件】默认标题段：b4 资格证明文件',
  'b4  资格证明文件',
  'b5  投标人名称：〔c1〕〔c2〕',
  'b6  投标方式：〔c3：☐独立法人  ☐联合体〕',
  '',
  '【章节 9：评分页码检索表】默认标题段：b9 评分页码检索表',
  'b9  评分页码检索表',
].join('\n');

test('splitTemplateTextByChapter: 按章节头拆分模版正文并保留章节 id', () => {
  const blocks = splitTemplateTextByChapter(templateText);
  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks.map((block) => block.chapterId), ['1', '2', '9']);
  assert.match(blocks[1].text, /b5  投标人名称：〔c1〕〔c2〕/);
  assert.doesNotMatch(blocks[1].text, /评分页码检索表/);
});

test('groupTemplateBlocks: 按字符上限把章节合并成多组', () => {
  const groups = groupTemplateBlocks(templateText, chapters, 80);
  assert.ok(groups.length >= 2);
  assert.deepEqual(groups.flatMap((group) => group.chapterIds).sort(), ['1', '2', '9']);
  // 每组文本都包含组内章节的章节头
  for (const group of groups) {
    for (const chapterId of group.chapterIds) {
      assert.match(group.text, new RegExp(`【章节 ${chapterId}：`));
    }
  }
});

test('buildBidTemplateClassificationMessages: 含读法规范、候选全覆盖要求与模版正文，rule 说明按章节启用', () => {
  const withRule = buildBidTemplateClassificationMessages({ templateText, candidates, chapters });
  assert.equal(withRule.length, 2);
  const content = withRule[1].content;
  assert.match(content, /候选全覆盖硬要求/);
  assert.match(content, /投标人名称：〔c1〕〔c2〕/);
  assert.match(content, /"rule"/);
  assert.match(content, /"chapter_id": "9"/);
  assert.doesNotMatch(content, /"fill":/);

  const withoutRule = buildBidTemplateClassificationMessages({
    templateText,
    candidates,
    chapters: chapters.filter((chapter) => !chapter.rule_page),
  });
  assert.match(withoutRule[1].content, /严禁使用 `"rule"`/);
  assert.match(buildSlotClassificationGuide({ allowRuleFillBy: false }), /只能取/);
});

test('normalizeTemplateClassification: 合法分类规范化（同身份同名合并、补充位置/清理/标题/条目/扩行透传）', () => {
  const raw = {
    fields: [
      { name: '投标人名称', subject: '投标人', fill_by: 'ai', candidate_ids: ['c1', 'p1'] },
      { name: '投标人名称', subject: '投标人', fill_by: 'ai', candidate_ids: ['c2'] },
      { name: '法定代表人签字', subject: '法定代表人', fill_by: 'manual', candidate_ids: ['c3'] },
      {
        name: '营业执照',
        subject: '投标人',
        fill_by: 'ai',
        candidate_ids: ['c20'],
        parts: [{ name: '营业执照副本' }, { name: '年检记录' }],
      },
      { name: '评分项', subject: '评分表', fill_by: 'rule', candidate_ids: ['c10'] },
      { name: '页码', subject: '评分表', fill_by: 'rule', candidate_ids: ['c11'] },
    ],
    ignored_candidate_ids: ['c4'],
    positions: [
      { id: 'p1', at: 'b5', op: 'span', before: '名称：', text: '␣␣', after: '（盖章）' },
      { id: 'p2', at: 'b6', op: 'insert', before: '日期：' },
    ],
    removals: [{ at: 'b2', text: '附件1：', kind: 'heading-number' }],
    headings: [{ chapter_id: '2', at: 'b4' }],
    repeats: [{ entries: [{ from: 'b6' }, { from: 'b7', to: 'b8' }] }],
    table_expansions: [{ table_id: 't1', template_row: 2, row_count: 10 }],
  };
  const { classification } = normalizeTemplateClassification(raw, candidates, chapters);
  const nameField = classification.fields.find((field) => field.name === '投标人名称');
  assert.deepEqual(nameField?.candidate_ids, ['c1', 'p1', 'c2']);
  assert.equal(nameField?.subject, '投标人');
  const licenseField = classification.fields.find((field) => field.name === '营业执照');
  assert.equal(licenseField?.parts?.length, 2);
  assert.deepEqual(classification.ignored_candidate_ids, ['c4']);
  assert.deepEqual(classification.positions.map((position) => position.id), ['p1']);
  assert.equal(classification.positions[0].text, '␣␣');
  assert.deepEqual(classification.removals, [{ at: 'b2', text: '附件1：', kind: 'heading-number' }]);
  assert.deepEqual(classification.headings, [{ chapter_id: '2', at: 'b4' }]);
  assert.equal(classification.repeats.length, 1);
  assert.deepEqual(classification.table_expansions, [{ table_id: 't1', template_row: 2, row_count: 10 }]);
  // 未被字段引用的 p2 被丢弃并告警
  assert.ok(classification.warnings.some((warning) => warning.includes('p2')));

  const expanded = expandTemplateClassification(classification);
  assert.deepEqual(expanded.fields.map((field) => field.candidate_id), ['c1', 'p1', 'c2', 'c3', 'c20', 'c10', 'c11']);
  assert.equal(expanded.fields.filter((field) => field.name === '投标人名称').length, 3);
  assert.equal(expanded.positions.length, 1);
  assert.equal(expanded.table_expansions?.length, 1);
});

test('normalizeTemplateClassification: 修复无效补充位置、未知候选引用、漏分类候选与同名冲突', () => {
  const raw = {
    fields: [
      { name: '投标人名称', subject: '投标人', fill_by: 'ai', candidate_ids: ['c1', 'c_unknown'] },
      { name: '投标人名称', subject: '本项目', fill_by: 'ai', candidate_ids: ['c2'] },
      { name: '无有效位置', subject: '投标人', fill_by: 'ai', candidate_ids: ['c_unknown_2'] },
      { name: '项目名称', subject: '本项目', fill_by: 'rule', candidate_ids: ['c4'] },
    ],
    ignored_candidate_ids: ['c_unknown_3'],
    positions: [
      { id: 'p1', at: 'b5', op: 'span' },
      { id: 'p2', at: 'b5', op: 'bogus' },
      { id: 'p3', at: 'b5', op: 'choose', text: '正本（副本）', options: ['正本'] },
    ],
  };
  const { classification, warnings } = normalizeTemplateClassification(raw, candidates, chapters);
  // 同名不同 subject 的字段被改名而不是合并
  const names = classification.fields.map((field) => field.name);
  assert.deepEqual(names, ['投标人名称', '投标人名称（2）', '项目名称']);
  // 无效 fill_by rule 在非 rule_page 章节降级为章节默认填写方式（投标函 auto_fill=false → manual）
  assert.equal(classification.fields.find((field) => field.name === '项目名称')?.fill_by, 'manual');
  // 所有未覆盖的候选自动进入 ignored
  assert.ok(classification.ignored_candidate_ids.includes('c3'));
  assert.ok(classification.ignored_candidate_ids.includes('c4') === false);
  assert.ok(classification.ignored_candidate_ids.includes('c20'));
  assert.equal(classification.positions.length, 0);
  assert.ok(warnings.some((warning) => warning.includes('c_unknown')));
  assert.ok(warnings.some((warning) => warning.includes('c_unknown_3')));
  assert.ok(warnings.some((warning) => warning.includes('p1')));
  assert.ok(warnings.some((warning) => warning.includes('p3')));
  assert.ok(warnings.some((warning) => warning.includes('自动忽略')));
});

test('normalizeTemplateClassification: 非附件位置忽略 parts；rule 行内其它候选移入 ignored', () => {
  const raw = {
    fields: [
      { name: '投标人名称', subject: '投标人', fill_by: 'ai', candidate_ids: ['c1'], parts: [{ name: '甲' }, { name: '乙' }] },
      { name: '评分项', subject: '评分表', fill_by: 'rule', candidate_ids: ['c10'] },
      { name: '页码', subject: '评分表', fill_by: 'ai', candidate_ids: ['c11'] },
    ],
    ignored_candidate_ids: ['c2', 'c3', 'c4', 'c20'],
  };
  const { classification } = normalizeTemplateClassification(raw, candidates, chapters);
  assert.equal(classification.fields.find((field) => field.name === '投标人名称')?.parts, undefined);
  // c11 与 rule 字段同行 → 移入 ignored，原字段被丢弃
  assert.ok(classification.ignored_candidate_ids.includes('c11'));
  assert.equal(classification.fields.some((field) => field.name === '页码'), false);
});

test('buildLocalClassification: 本地兜底分类保持原确定性分类结果', () => {
  const local = buildLocalClassification(candidates.slice(0, 4), chapters);
  assert.deepEqual(local.fields.map((field) => field.name), ['投标人名称', '投标人名称（2）', '投标方式', '项目名称']);
  assert.equal(local.fields[0].fill_by, 'ai');
  assert.equal(local.fields[3].fill_by, 'manual');
  assert.deepEqual(local.positions, []);
  assert.deepEqual(local.ignored_candidate_ids, []);
});

test('mergeTemplateClassifications: 跨组合并同身份字段、冲突改名并重命名重复补充位置', () => {
  const first: BidTemplateClassification = {
    fields: [{ name: '项目名称', subject: '本项目', fill_by: 'ai', candidate_ids: ['c1', 'p1'] }],
    ignored_candidate_ids: [],
    positions: [{ id: 'p1', at: 'b1', op: 'insert', before: '名称：' }],
    removals: [],
    headings: [],
    repeats: [],
    table_expansions: [],
    warnings: [],
  };
  const second: BidTemplateClassification = {
    fields: [
      { name: '项目名称', subject: '本项目', fill_by: 'ai', candidate_ids: ['c2', 'p1'] },
      { name: '项目名称', subject: '招标人', fill_by: 'manual', candidate_ids: ['c3'] },
    ],
    ignored_candidate_ids: ['c4'],
    positions: [{ id: 'p1', at: 'b9', op: 'insert', before: '名称：' }],
    removals: [{ at: 'b2', text: '格式一' }],
    headings: [],
    repeats: [],
    table_expansions: [],
    warnings: [],
  };
  const merged = mergeTemplateClassifications([first, second]);
  assert.equal(merged.fields.length, 2);
  assert.deepEqual(merged.fields[0].candidate_ids, ['c1', 'p1', 'c2', 'p1_2']);
  assert.equal(merged.fields[1].name, '项目名称（2）');
  assert.deepEqual(merged.fields[1].candidate_ids, ['c3']);
  assert.deepEqual(merged.positions.map((position) => position.id), ['p1', 'p1_2']);
  assert.deepEqual(merged.ignored_candidate_ids, ['c4']);
});

test('classifyBidTemplate: AI 返回 JSON（含代码块围栏）走 AI 分类；异常时整组回退本地分类', async () => {
  const aiResult = {
    fields: [
      { name: '投标人名称', subject: '投标人', fill_by: 'ai', candidate_ids: ['c1', 'c2'] },
      { name: '项目名称', subject: '本项目', fill_by: 'ai', candidate_ids: ['c4'] },
    ],
    ignored_candidate_ids: ['c3', 'c20', 'c10', 'c11'],
    positions: [],
    removals: [],
    headings: [],
    repeats: [],
    table_expansions: [],
  };
  const ai = await classifyBidTemplate({
    templateText,
    candidates,
    chapters,
    requestJson: async () => `\`\`\`json\n${JSON.stringify(aiResult)}\n\`\`\``,
  });
  assert.equal(ai.source, 'ai');
  assert.equal(ai.aiGroups, 1);
  assert.deepEqual(ai.classification.fields.map((field) => field.name), ['投标人名称', '项目名称']);
  assert.deepEqual(ai.classification.fields[0].candidate_ids, ['c1', 'c2']);

  const fallback = await classifyBidTemplate({
    templateText,
    candidates,
    chapters,
    requestJson: async () => { throw new Error('上游 502'); },
  });
  assert.equal(fallback.source, 'local');
  assert.equal(fallback.aiGroups, 0);
  assert.ok(fallback.warnings.some((warning) => warning.includes('AI 语义分类失败')));
  assert.ok(fallback.classification.fields.length > 0);

  const local = await classifyBidTemplate({ templateText, candidates, chapters });
  assert.equal(local.source, 'local');
  assert.equal(local.aiGroups, 0);
});

test('repairBidTemplateClassification: 回传校验错误与上一轮分类，重新输出规范化结果', async () => {
  const previous: BidTemplateClassification = {
    fields: [{ name: '投标人名称', subject: '投标人', fill_by: 'manual', candidate_ids: ['c1'] }],
    ignored_candidate_ids: ['c2', 'c3', 'c4', 'c20', 'c10', 'c11'],
    positions: [],
    removals: [],
    headings: [],
    repeats: [],
    table_expansions: [],
    warnings: [],
  };
  const raw = {
    fields: [
      { name: '投标人名称', subject: '投标人', fill_by: 'manual', candidate_ids: ['c1', 'c2'] },
      { name: '项目名称', subject: '本项目', fill_by: 'ai', candidate_ids: ['c4'] },
    ],
    ignored_candidate_ids: ['c3', 'c20', 'c10', 'c11'],
    positions: [],
    removals: [],
    headings: [],
    repeats: [],
    table_expansions: [],
  };
  let captured: Record<string, unknown> | null = null;
  const result = await repairBidTemplateClassification({
    templateText,
    candidates,
    chapters,
    previous,
    error: '同名字段「投标人名称」的 fill_by 不一致',
    round: 1,
    logTitle: '测试分类',
    requestJson: async (request) => {
      captured = request;
      return `\`\`\`json\n${JSON.stringify(raw)}\n\`\`\``;
    },
  });
  assert.ok(captured);
  const request = captured as { messages: Array<{ role: string; content: string }>; logTitle: string };
  const last = request.messages[request.messages.length - 1];
  assert.equal(last.role, 'user');
  assert.match(last.content, /同名字段「投标人名称」的 fill_by 不一致/);
  assert.match(last.content, /"name": "投标人名称"/);
  assert.equal(request.logTitle, '测试分类-修复第1轮');
  assert.deepEqual(result.classification.fields.map((field) => field.name), ['投标人名称', '项目名称']);
  assert.deepEqual(result.classification.fields[0].candidate_ids, ['c1', 'c2']);
});
