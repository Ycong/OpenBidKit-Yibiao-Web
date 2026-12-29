import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildExtractedProfile,
  buildExtractionMessages,
  findOmissions,
  locateFormatExcerpts,
  normalizeExtraction,
} from './presetExtraction';

const TENDER = [
  '技术标正文采用宋体四号字，行距固定值25磅，首行缩进2字符。',
  '技术标页边距上下左右均为2.5厘米。',
  '技术标页眉不得有内容，页脚只准出现页码。',
  '技术标正文不得使用加粗、彩色文字。',
  '技术标正文两端对齐。',
].join('\n');

const parsedExtraction = {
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
  notes: '  备注  ',
};

test('preset-extraction: 定位格式条款窗口并生成提示词', () => {
  const located = locateFormatExcerpts(`一、招标范围\n${TENDER}\n商务标其他要求`);
  assert.ok(located.excerpts.length >= 1);
  assert.match(located.text, /【片段 1】/);
  assert.match(located.text, /技术标正文采用宋体四号字/);
  assert.match(located.text, /技术标页边距上下左右均为2.5厘米/);
  assert.equal(locateFormatExcerpts('普通商务条款，没有格式要求。').text, '');
  const messages = buildExtractionMessages(located.text);
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /只输出 JSON/);
  assert.match(messages[1].content, /body\.font_cn/);
  assert.match(messages[1].content, /技术标正文采用宋体四号字/);
});

test('preset-extraction: 归一化 AI 字段、换算字号、核对依据并丢弃未知项', () => {
  const extraction = normalizeExtraction(parsedExtraction, TENDER);
  assert.equal(extraction.fields['body.font_cn'].value, '宋体');
  assert.equal(extraction.fields['body.font_cn'].verified, true);
  assert.equal(extraction.fields['body.size_pt'].value, 14);
  assert.equal(extraction.fields['body.line_pt'].value, 25);
  assert.equal(extraction.fields['body.line_rule'].value, 'exact');
  assert.equal(extraction.fields['body.line_rule'].verified, true);
  assert.equal(extraction.fields['body.first_line_indent_chars'].value, 2);
  assert.equal(extraction.fields['page.margin_top_cm'].value, 2.5);
  assert.equal(extraction.fields['structure.forbid_header_content'].value, true);
  assert.equal(extraction.fields['structure.page_number'].value, 'footer_only');
  assert.equal(extraction.fields['body.allow_bold'].value, false);
  assert.equal(extraction.fields['body.alignment'].value, 'both');
  assert.equal(extraction.fields['body.font_en'].verified, false);
  assert.equal(extraction.fields['body.font_en'].issue, undefined);
  assert.deepEqual(extraction.manual, ['标题居中']);
  assert.deepEqual(extraction.manualFields, [[]]);
  assert.equal(extraction.notes, '备注');
  assert.ok(extraction.dropped.some((item) => item.includes('unknown.field')));

  const withoutEvidence = normalizeExtraction({
    fields: { 'body.size_pt': { value: '四号', evidence: '原文没有这句话' } },
    manual: [],
  }, TENDER);
  assert.equal(withoutEvidence.fields['body.size_pt'].value, 14);
  assert.equal(withoutEvidence.fields['body.size_pt'].verified, false);

  const missing = normalizeExtraction({ fields: { 'body.allow_bold': { value: 'false', evidence: '技术标正文不得使用加粗、彩色文字' } }, manual: [] }, TENDER);
  assert.equal(missing.fields['body.allow_bold'].verified, true);
  assert.equal(normalizeExtraction({ fields: {} }, TENDER).fields['body.line_rule'], undefined);
});

test('preset-extraction: 生成预设档案，未提取项不检查并保留人工条款', () => {
  const extraction = normalizeExtraction(parsedExtraction, TENDER);
  const built = buildExtractedProfile(extraction);
  assert.equal(built.profile.body.font_cn, '宋体');
  assert.equal(built.profile.body.size_pt, 14);
  assert.equal(built.profile.body.line_rule, 'exact');
  assert.equal(built.profile.body.line_pt, 25);
  assert.equal(built.profile.body.first_line_indent_chars, 2);
  assert.equal(built.profile.page.margin_top_cm, 2.5);
  assert.equal(built.profile.page.margin_bottom_cm, null);
  assert.equal(built.profile.structure.forbid_header_content, true);
  assert.equal(built.profile.structure.page_number, 'footer_only');
  assert.equal(built.profile.body.allow_bold, false);
  assert.equal(built.profile.body.allow_color, false);
  assert.equal(built.profile.body.alignment, 'both');
  assert.equal(built.profile.body.allow_italic, null);
  assert.ok(built.unspecified.includes('page.margin_bottom_cm'));
  assert.ok(!built.unspecified.includes('body.line_multiple'));
  assert.equal(built.profile.body.line_multiple, null);
  assert.ok(!built.unspecified.includes('body.line_pt'));

  const multiple = normalizeExtraction({
    fields: {
      'body.line_multiple': { value: '1.5倍', evidence: '技术标正文行距为1.5倍' },
    },
    manual: [],
  }, '技术标正文行距为1.5倍。');
  const builtMultiple = buildExtractedProfile(multiple);
  assert.equal(builtMultiple.profile.body.line_rule, 'multiple');
  assert.equal(builtMultiple.profile.body.line_multiple, 1.5);
  assert.equal(builtMultiple.profile.body.line_pt, null);
  assert.ok(!builtMultiple.unspecified.includes('body.line_pt'));
});

test('preset-extraction: 疑似漏提按原文句子、字段与人工条款排除', () => {
  const excerpt = '技术标正文行距为1.5倍。技术标不得有页眉。商务标不适用。';
  const extraction = normalizeExtraction({ fields: {}, manual: [] }, excerpt);
  const omissions = findOmissions(excerpt, extraction);
  assert.deepEqual(omissions.map((item) => item.topic), ['页眉', '行距']);
  assert.deepEqual(omissions.find((item) => item.topic === '页眉')?.fields, ['structure.forbid_header_content']);
  assert.equal(omissions.find((item) => item.topic === '行距')?.sentence, '技术标正文行距为1.5倍');

  const covered = normalizeExtraction({
    fields: {},
    manual: ['页眉要求：不得有页眉'],
  }, excerpt);
  const coveredOmissions = findOmissions(excerpt, covered);
  assert.deepEqual(coveredOmissions.map((item) => item.topic), ['行距']);

  const exempt = normalizeExtraction({ fields: {}, manual: [] }, '技术标正文行距不作要求。');
  assert.deepEqual(findOmissions('技术标正文行距不作要求。', exempt).map((item) => item.topic), []);
});
