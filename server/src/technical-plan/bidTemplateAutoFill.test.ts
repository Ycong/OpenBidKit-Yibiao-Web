// P0-3 商务模板普通字段 AI 自动填值测试：候选筛选、证据校验、待核对标记、金额大小写联动与取消。
import assert from 'node:assert/strict';
import test from 'node:test';
import { toChineseAmount } from './boqCalculator';
import { autoFillBidTemplateFields, findBidTemplateAmountPairs } from './bidTemplateAutoFill';
import type { BidTemplateFieldDefinition } from './bidTemplate';

const baseFields: BidTemplateFieldDefinition[] = [
  { id: 'f-project', name: '项目名称', kind: 'text' },
  { id: 'f-code', name: '项目编号', kind: 'text' },
  { id: 'f-bidder', name: '投标人名称', kind: 'text', fill_by: 'ai' },
  { id: 'f-lower', name: '投标总价（小写）', kind: 'text' },
  { id: 'f-upper', name: '投标总价（大写）', kind: 'text' },
  { id: 'f-period', name: '投标有效期', kind: 'select', options: ['30天', '60天', '90天'] },
  { id: 'f-sme', name: '是否中小企业', kind: 'choice', options: ['是', '否'] },
  { id: 'f-cert', name: '资质证书编号', kind: 'text' },
  { id: 'f-optional', name: '备注（选填）', kind: 'text', instruction: '如不适用可不填' },
  { id: 'f-required-blank', name: '法定代表人', kind: 'text' },
  { id: 'f-rule', name: '响应页码', kind: 'text', fill_by: 'rule' },
  { id: 'f-manual', name: '签字', kind: 'text', fill_by: 'manual', signature: true },
  { id: 'f-attach', name: '营业执照', kind: 'attachment' },
  { id: 'f-table', name: '人员表', kind: 'table' },
  { id: 'f-existing', name: '投标日期', kind: 'text' },
];

function aiResponse() {
  return {
    suggestions: [
      { id: 'f-project', action: 'value', value: '智慧园区项目', confidence: 0.95, evidence: [{ source: 'project', ref: '项目名称', quote: '智慧园区项目' }] },
      { id: 'f-code', action: 'value', value: 'XM-001', confidence: 0.9, evidence: [{ source: 'project', ref: '项目编码', quote: 'XM-001' }] },
      { id: 'f-bidder', action: 'value', value: '示例建设有限公司', confidence: 0.9, evidence: [{ source: 'credential-library', ref: '公司名称', quote: '示例建设有限公司' }] },
      { id: 'f-lower', action: 'value', value: '1234.56', confidence: 0.9, evidence: [{ source: 'tender-file', ref: '投标报价', quote: '1234.56' }] },
      { id: 'f-upper', action: 'value', value: 'AI 猜的大写', confidence: 0.9, evidence: [{ source: 'tender-file', ref: '投标报价', quote: '1234.56' }] },
      { id: 'f-period', action: 'option', option: '90天', confidence: 0.9, evidence: [{ source: 'tender-analysis', quote: '投标有效期90天' }] },
      { id: 'f-sme', action: 'selected', selected: ['是'], confidence: 0.85, evidence: [{ source: 'credential-library', quote: '中小企业' }] },
      { id: 'f-cert', action: 'value', value: 'D123', confidence: 0.9, evidence: [] },
      { id: 'f-optional', action: 'blank', confidence: 0.9 },
      { id: 'f-required-blank', action: 'blank', confidence: 0.9 },
      { id: 'f-rule', action: 'value', value: '不应出现', confidence: 0.9, evidence: [{ source: 'tender-file' }] },
    ],
  };
}

test('普通字段预填：证据/类型校验、选填留空、金额大写联动与已填跳过', async () => {
  let received: Record<string, unknown> | null = null;
  const progress: Array<[string, number]> = [];
  const result = await autoFillBidTemplateFields(
    {
      fields: baseFields,
      existingValues: { 'f-existing': { id: 'f-existing', value: '2026-01-01' } },
      context: {
        project: { name: '智慧园区项目', projectCode: 'XM-001', bidderName: '示例建设有限公司' },
        tenderAnalysis: '投标有效期90天',
        credentialFacts: '公司名称：示例建设有限公司',
        tenderExcerpt: '投标报价：1234.56 元',
      },
    },
    {
      requestJson: async (request) => {
        received = request;
        return aiResponse();
      },
      onProgress: (message, value) => progress.push([message, value]),
    },
  );

  const byId = new Map(result.suggestions.map((item) => [item.id, item]));
  // 只保留普通字段，排除规则表/人工/附件/整表/已有值
  for (const excluded of ['f-rule', 'f-manual', 'f-attach', 'f-table', 'f-existing']) {
    assert.equal(byId.has(excluded), false, `${excluded} 不应进入预填建议`);
  }
  assert.equal(result.suggestions.length, 10);
  assert.equal(result.summary.skippedExisting, 1);

  // 有证据的文本/择一/勾选正常落建议
  assert.equal(byId.get('f-project')?.fill?.value, '智慧园区项目');
  assert.equal(byId.get('f-project')?.needsReview, false);
  assert.equal(byId.get('f-project')?.evidence[0]?.source, 'project');
  assert.equal(byId.get('f-period')?.fill?.option, '90天');
  assert.equal(byId.get('f-period')?.action, 'option');
  assert.equal(byId.get('f-sme')?.fill?.selected?.[0], '是');
  assert.equal(byId.get('f-sme')?.action, 'selected');

  // 金额大写由程序换算并覆盖 AI 猜测
  assert.equal(byId.get('f-upper')?.fill?.value, toChineseAmount('1234.56'));
  assert.match(byId.get('f-upper')?.reason || '', /自动换算大写金额/);
  assert.equal(byId.get('f-upper')?.evidence[0]?.source, 'linked-field');
  assert.equal(byId.get('f-upper')?.needsReview, false);

  // 无依据的资质编号不得给可回填值，必须标待核对
  assert.equal(byId.get('f-cert')?.needsReview, true);
  assert.equal(byId.get('f-cert')?.fill, undefined);
  assert.match(byId.get('f-cert')?.reason || '', /依据/);

  // 选填字段可留空；未标可选的字段不得自动留空
  assert.equal(byId.get('f-optional')?.action, 'blank');
  assert.equal(byId.get('f-optional')?.fill?.blank, true);
  assert.equal(byId.get('f-optional')?.needsReview, false);
  assert.equal(byId.get('f-required-blank')?.needsReview, true);
  assert.equal(byId.get('f-required-blank')?.fill, undefined);

  // summary 数值一致
  assert.equal(result.summary.candidates, 10);
  assert.equal(result.summary.blank, 1);
  assert.equal(result.summary.needsReview, 2);
  assert.equal(result.summary.suggested, 7);
  assert.equal(result.summary.batches, 1);
  assert.equal(result.summary.skippedExisting, 1);
  assert.deepEqual(result.warnings, []);
  assert.equal(progress.at(-1)?.[1], 100);

  // 提示词包含资料来源与候选字段，但不包含被排除字段
  assert.ok(received);
  const userContent = String((received as { messages: Array<{ content: string }> }).messages[1].content);
  assert.match(userContent, /source=credential-library/);
  assert.match(userContent, /f-project/);
  assert.doesNotMatch(userContent, /f-rule/);
  assert.doesNotMatch(userContent, /f-existing/);
});

test('普通字段预填：非法选项/空值降级为待核对，未知 id 忽略，缺失字段补待核对', async () => {
  const fields: BidTemplateFieldDefinition[] = [
    { id: 's1', name: '投标有效期', kind: 'select', options: ['30天', '60天'] },
    { id: 'c1', name: '是否中小企业', kind: 'choice', options: ['是', '否'] },
    { id: 't1', name: '项目名称', kind: 'text' },
    { id: 't2', name: '项目编号', kind: 'text' },
    { id: 't3', name: '工期', kind: 'text' },
  ];
  const result = await autoFillBidTemplateFields(
    { fields, existingValues: {}, context: { project: {} } },
    {
      requestJson: async () => ({
        suggestions: [
          { id: 's1', action: 'option', option: '999天', confidence: 0.9, evidence: [{ source: 'tender-analysis', quote: '投标有效期999天' }] },
          { id: 'c1', action: 'selected', selected: ['不确定'], confidence: 0.9, evidence: [{ source: 'tender-analysis' }] },
          { id: 't1', action: 'value', value: '   ', confidence: 0.9, evidence: [{ source: 'project' }] },
          { id: 'unknown', action: 'value', value: 'x', confidence: 0.9, evidence: [{ source: 'project' }] },
          { id: 't3', action: 'value', value: '30日历天', confidence: 0.4, evidence: [{ source: 'tender-file', quote: '工期30日历天' }] },
        ],
      }),
    },
  );
  const byId = new Map(result.suggestions.map((item) => [item.id, item]));
  assert.equal(byId.size, 5);
  assert.equal(byId.has('unknown'), false);
  for (const id of ['s1', 'c1', 't1', 't2']) {
    assert.equal(byId.get(id)?.needsReview, true, `${id} 应为待核对`);
    assert.equal(byId.get(id)?.fill, undefined, `${id} 不应带可回填值`);
  }
  // 低置信度但具依据：保留建议值，同时标待核对
  assert.equal(byId.get('t3')?.needsReview, true);
  assert.equal(byId.get('t3')?.fill?.value, '30日历天');
  assert.equal(result.summary.needsReview, 5);
  assert.equal(result.summary.suggested, 0);
});

test('普通字段预填：AI 返回非 JSON 时报错；批次部分失败时保留告警', async () => {
  const fields: BidTemplateFieldDefinition[] = [
    { id: 'a', name: '项目名称', kind: 'text' },
    { id: 'b', name: '项目编号', kind: 'text' },
  ];
  await assert.rejects(
    () => autoFillBidTemplateFields(
      { fields, existingValues: {}, context: { project: {} } },
      { requestJson: async () => '这不是 JSON' },
    ),
    /不是有效 JSON|不是 JSON 对象/,
  );

  let calls = 0;
  const partial = await autoFillBidTemplateFields(
    { fields, existingValues: {}, context: { project: {} } },
    {
      batchSize: 1,
      requestJson: async () => {
        calls += 1;
        if (calls === 1) throw new Error('网络超时');
        return { suggestions: [{ id: 'b', action: 'value', value: 'XM-2', confidence: 0.9, evidence: [{ source: 'project', quote: 'XM-2' }] }] };
      },
    },
  );
  assert.equal(partial.warnings.length, 1);
  assert.match(partial.warnings[0], /第 1\/2 批字段 AI 预填失败/);
  const byId = new Map(partial.suggestions.map((item) => [item.id, item]));
  assert.equal(byId.get('a')?.needsReview, true);
  assert.equal(byId.get('b')?.fill?.value, 'XM-2');
});

test('普通字段预填：取消信号触发后立即中止', async () => {
  let called = 0;
  await assert.rejects(
    () => autoFillBidTemplateFields(
      { fields: baseFields, existingValues: {}, context: { project: {} } },
      {
        requestJson: async () => {
          called += 1;
          return { suggestions: [] };
        },
        shouldCancel: () => true,
      },
    ),
    /任务已取消/,
  );
  assert.equal(called, 0);
});

test('金额大小写字段配对只匹配同名去掉大写/小写标记的字段', () => {
  const pairs = findBidTemplateAmountPairs([
    { id: '1', name: '投标总价（小写）' },
    { id: '2', name: '投标总价（大写）' },
    { id: '3', name: '投标总价小写' },
    { id: '4', name: '投标总价大写' },
    { id: '5', name: '投标总价' },
  ]);
  assert.equal(pairs.length, 2);
  assert.ok(pairs.some((pair) => pair.lower.id === '1' && pair.upper.id === '2'));
});
