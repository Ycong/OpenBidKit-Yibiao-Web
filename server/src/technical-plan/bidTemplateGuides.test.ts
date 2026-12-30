import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BID_TEMPLATE_AUTO_FILL_MODES,
  buildBidTemplateModeGuide,
  buildBidTemplateSpecialGuides,
  buildRuleTableCompileGuide,
  isBidTemplateAutoFillMode,
} from './bidTemplateGuides';
import {
  buildBidTemplateClassificationMessages,
  buildSlotClassificationGuide,
} from './bidTemplatePrompt';
import { buildRuleTableGenerationMessages, type RuleTableSpecs } from './bidTemplateRuleTables';
import { locateChaptersInBlocks, type BidTemplateOutlineLeaf } from './bidTemplate';
import { buildLocalClassification, type BidTemplateCandidate, type BidTemplateChapterMeta } from './bidTemplateClassification';
import type { ListBlocksSource } from '../openxml/service';

function paragraph(index: number, text: string, heading = false, outlineLevel = 0): ListBlocksSource['blocks'][number] {
  return { index, kind: 'paragraph', heading, outline_level: outlineLevel, empty: false, text };
}

const modeChapters: BidTemplateChapterMeta[] = [
  { id: 'letter', title: '投标函', auto_fill: true, content_mode: 'bid-letter', start_block: 0, end_block: 2 },
  { id: 'fill', title: '资格证明文件', auto_fill: true, content_mode: 'template-fill', start_block: 2, end_block: 4 },
  { id: 'rule', title: '评分因素页码检索表', auto_fill: true, rule_page: true, content_mode: 'rule-page', rule_basis: 'both', start_block: 4, end_block: 6 },
  { id: 'price', title: '已标价工程量清单', auto_fill: false, content_mode: 'priced-boq', start_block: 6, end_block: 8 },
];

test('isBidTemplateAutoFillMode: 对齐桌面 isAutoFillTemplateMode（含投标函/政策声明/产品配置/节能清单/规则页码）', () => {
  for (const mode of ['template-fill', 'rule-page', 'bid-letter', 'policy-declaration', 'product-config-list', 'energy-eco-list']) {
    assert.equal(isBidTemplateAutoFillMode(mode), true, mode);
    assert.equal(BID_TEMPLATE_AUTO_FILL_MODES.has(mode), true, mode);
  }
  for (const mode of ['manual-fill', 'priced-boq', 'bid-opening-summary', 'itemized-pricing', 'unknown', '']) {
    assert.equal(isBidTemplateAutoFillMode(mode), false, mode);
  }
});

test('专项指南：按 content_mode 给出差异化的挖槽/附件/留空规则', () => {
  const templateFill = buildBidTemplateModeGuide('template-fill');
  assert.match(templateFill, /仅标题附文件章节不补附件槽/);
  assert.match(templateFill, /选填留空边界/);
  assert.match(templateFill, /如不适用可不填/);
  assert.match(templateFill, /parts/);

  const letter = buildBidTemplateModeGuide('bid-letter');
  assert.match(letter, /投标总价（小写）/);
  assert.match(letter, /投标总价（大写）/);

  const policy = buildBidTemplateModeGuide('policy-declaration');
  assert.match(policy, /中小企业声明函/);
  assert.match(policy, /options/);

  const product = buildBidTemplateModeGuide('product-config-list');
  assert.match(product, /table_expansions/);
  assert.match(product, /不使用 `fill_by="rule"`/);

  const energy = buildBidTemplateModeGuide('energy-eco-list');
  assert.match(energy, /节能产品/);
  assert.match(energy, /blank/);

  const pricing = buildBidTemplateModeGuide('priced-boq');
  assert.match(pricing, /整表报价数据/);
  assert.match(pricing, /只为表外固定信息/);

  const rule = buildBidTemplateModeGuide('rule-page');
  assert.match(rule, /op="table"/);
  assert.match(rule, /真实资信证明材料/);
  assert.match(rule, /未使用的原表样板行/);

  const manual = buildBidTemplateModeGuide('manual-fill');
  assert.match(manual, /一律 `manual`/);
  assert.equal(buildBidTemplateModeGuide('unknown-mode'), '');
});

test('buildBidTemplateSpecialGuides: 只输出本批章节出现的模式，并附章节-模式对照', () => {
  const guide = buildBidTemplateSpecialGuides(modeChapters);
  assert.match(guide, /content_mode=rule-page/);
  assert.match(guide, /rule_basis=both/);
  assert.match(guide, /投标书\/投标函（bid-letter）/);
  assert.match(guide, /评分因素页码检索表/);
  assert.match(guide, /已标价工程量清单（priced-boq）/);
  assert.doesNotMatch(guide, /政策类声明函（policy-declaration）/);
  assert.equal(buildBidTemplateSpecialGuides([{ id: 'x', title: '无模式', auto_fill: true, start_block: 0, end_block: 1 }]), '');
  assert.equal(buildBidTemplateSpecialGuides([]), '');
});

test('buildBidTemplateClassificationMessages: 章节列表带 content_mode，且规则表章节启用 rule 与专项指南', () => {
  const candidates: BidTemplateCandidate[] = [
    { candidate_id: 'c1', kind: 'text-placeholder', suggested_name: '项目名称', chapter_id: 'letter' },
    { candidate_id: 'c2', kind: 'empty-table-cell', suggested_name: '页码', chapter_id: 'rule' },
  ];
  const templateText = [
    '【章节 letter：投标函】默认标题段：b0 投标函',
    'b0 投标函',
    'b1 项目名称：〔c1〕',
    '【章节 rule：评分因素页码检索表】默认标题段：b2 评分因素页码检索表',
    'b2 评分因素页码检索表',
  ].join('\n');
  const messages = buildBidTemplateClassificationMessages({ templateText, candidates, chapters: modeChapters });
  const user = messages[1].content;
  assert.match(user, /"content_mode": "bid-letter"/);
  assert.match(user, /"rule_basis": "both"/);
  assert.match(user, /章节类型专项指南/);
  assert.match(user, /投标总价（小写）/);
  assert.match(user, /规则和页码（rule-page）/);
  assert.match(user, /fill_by` 取 `"rule"/);
  assert.match(user, /整表报价数据/);

  const withoutRule = buildBidTemplateClassificationMessages({
    templateText,
    candidates: [candidates[0]],
    chapters: [modeChapters[0], modeChapters[1]],
  });
  assert.match(withoutRule[1].content, /严禁使用 `"rule"`/);
  assert.doesNotMatch(withoutRule[1].content, /规则和页码（rule-page）/);
  assert.match(withoutRule[1].content, /通用模板填写（template-fill）/);
});

test('规则表编制提示词：注入专项红线、资信库事实与可用证据清单', () => {
  const specs: RuleTableSpecs = {
    tables: [{
      table_id: 'T1',
      title: '评分因素页码检索表',
      section: '评分因素页码检索表',
      row_count: 2,
      grid_columns: 3,
      field_ids: ['f1'],
      rows: [{ row: 1, cells: [{ column: 0, text: '序号' }] }],
    }],
    slots: [],
  };
  const messages = buildRuleTableGenerationMessages({
    specs,
    context: {
      credentialFacts: '公司名称：示例建设有限公司',
      credentialImages: '公司资质 · 营业执照（license.png）',
      outline: [{ id: 'n1', title: '资格证明文件', contentMode: 'template-fill' }],
    },
  });
  const user = messages[1].content;
  assert.match(user, /规则和页码编制专项指南/);
  assert.match(user, /证明材料页码真实性核验/);
  assert.match(user, /未使用行留空/);
  assert.match(user, /选填留空边界/);
  assert.match(user, /企业资信库事实/);
  assert.match(user, /公司名称：示例建设有限公司/);
  assert.match(user, /企业资信库证据图片清单/);
  assert.match(user, /营业执照/);
  assert.match(user, /\{\{YBPAGE:/);
  assert.match(buildRuleTableCompileGuide('technical'), /rule_basis=technical/);
});

test('locateChaptersInBlocks: content_mode 透传、auto_fill 按模式判定、多原件命中时告警并选最匹配原件', () => {
  const sources: ListBlocksSource[] = [
    {
      path: 'technical-plan/tender-originals/a.docx',
      blocks: [
        paragraph(0, '投标函', true, 1),
        paragraph(1, '资格证明文件', true, 1),
      ],
    },
    {
      path: 'technical-plan/tender-originals/b.docx',
      blocks: [
        paragraph(0, '评分因素页码检索表', true, 1),
        paragraph(1, '1 营业执照 第 页', false, 0),
        paragraph(2, '已标价工程量清单', true, 1),
        paragraph(3, '工程量清单', false, 0),
      ],
    },
  ];
  const leaves: BidTemplateOutlineLeaf[] = [
    { id: '1', title: '投标函', contentMode: 'bid-letter' },
    { id: '2', title: '资格证明文件', contentMode: 'template-fill' },
    { id: '3', title: '评分因素页码检索表', contentMode: 'rule-page', ruleBasis: 'both' },
    { id: '4', title: '已标价工程量清单', contentMode: 'priced-boq' },
    { id: '5', title: '人工资料', contentMode: 'manual-fill' },
  ];
  const { chapters, warnings } = locateChaptersInBlocks(leaves, sources);
  const byId = new Map(chapters.map((chapter) => [chapter.id, chapter]));
  assert.equal(byId.get('1')?.auto_fill, true);
  assert.equal(byId.get('1')?.content_mode, 'bid-letter');
  assert.equal(byId.get('2')?.auto_fill, true);
  assert.equal(byId.get('3')?.auto_fill, true);
  assert.equal(byId.get('3')?.rule_page, true);
  assert.equal(byId.get('3')?.rule_basis, 'both');
  assert.equal(byId.get('3')?.source, 'technical-plan/tender-originals/b.docx');
  assert.equal(byId.get('4')?.auto_fill, false);
  assert.equal(byId.get('4')?.content_mode, 'priced-boq');
  assert.equal(byId.get('4')?.source, 'technical-plan/tender-originals/b.docx');
  assert.ok(warnings.some((warning) => warning.includes('人工资料')));

  const duplicate = locateChaptersInBlocks([
    { id: '1', title: '投标函', contentMode: 'bid-letter' },
  ], [
    { path: 'a.docx', blocks: [paragraph(0, '投标函', true, 1)] },
    { path: 'b.docx', blocks: [paragraph(0, '投标函', true, 1), paragraph(1, '正文')] },
  ]);
  assert.equal(duplicate.chapters[0].source, 'a.docx');
  assert.ok(duplicate.warnings.some((warning) => warning.includes('多份招标原件中均命中') && warning.includes('b.docx')));

  const selected = locateChaptersInBlocks([
    { id: '1', title: '投标函', contentMode: 'bid-letter' },
  ], [
    { path: 'a.docx', blocks: [paragraph(0, '投标函', true, 1)] },
    { path: 'b.docx', blocks: [paragraph(0, '投标函', true, 1), paragraph(1, '正文')] },
  ], { sourceSelections: { '1': 'b.docx' } });
  assert.equal(selected.chapters[0].source, 'b.docx');
  assert.deepEqual(selected.chapters[0].source_candidates, ['a.docx', 'b.docx']);
  assert.ok(selected.warnings.some((warning) => warning.includes('已选用《b.docx》')));
  const missingSelection = locateChaptersInBlocks([
    { id: '1', title: '投标函', contentMode: 'bid-letter' },
  ], [
    { path: 'a.docx', blocks: [paragraph(0, '投标函', true, 1)] },
    { path: 'b.docx', blocks: [paragraph(0, '资格证明文件', true, 1)] },
  ], { sourceSelections: { '1': 'b.docx' } });
  assert.equal(missingSelection.chapters.length, 0);
  assert.ok(missingSelection.warnings.some((warning) => warning.includes('所选原件中未定位到章节《投标函》')));

  // 本地确定性分类回退仍可用（不依赖指南或 AI）。
  const fallback = buildLocalClassification([
    { candidate_id: 'c1', kind: 'text-placeholder', suggested_name: '项目名称', chapter_id: '2' },
  ], modeChapters);
  assert.equal(fallback.fields[0].name, '项目名称');
  assert.match(buildSlotClassificationGuide({ allowRuleFillBy: true }), /"rule"/);
});
