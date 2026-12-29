import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildBusinessTableMessages,
  collectBusinessTableLeaves,
  generateBusinessTableContent,
  normalizeBusinessTableMarkdown,
} from './businessTables';

test('collectBusinessTableLeaves: 收集全部可自动生成表格的商务叶子', () => {
  const outline = [
    { id: '1', title: '封面', contentMode: 'template-fill' },
    {
      id: '2', title: '商务部分', children: [
        { id: '2.1', title: '开标一览表', contentMode: 'bid-opening-summary' },
        { id: '2.2', title: '技术要求点对点应答表', contentMode: 'rule-page' },
        { id: '2.3', title: '已标价工程量清单', content_mode: 'priced-boq' },
        { id: '2.4', title: '技术方案', contentMode: 'ai-generate' },
        { id: '2.5', title: '开标分项一览表', contentMode: 'itemized-pricing' },
        { id: '2.6', title: '节能环保产品清单', contentMode: 'energy-eco-list' },
        { id: '2.7', title: '产品配置清单', contentMode: 'product-config-list' },
      ],
    },
  ];
  const leaves = collectBusinessTableLeaves(outline);
  assert.deepEqual(leaves.map((leaf) => [leaf.id, leaf.contentMode]), [
    ['2.1', 'bid-opening-summary'],
    ['2.2', 'rule-page'],
    ['2.3', 'priced-boq'],
    ['2.5', 'itemized-pricing'],
    ['2.6', 'energy-eco-list'],
    ['2.7', 'product-config-list'],
  ]);
});

test('buildBusinessTableMessages: rule-page 注入表头与招标分析资料，要求只输出表格', () => {
  const messages = buildBusinessTableMessages({
    leaf: { id: '2.2', title: '技术要求点对点应答表', contentMode: 'rule-page' },
    context: {
      projectOverview: '某信息化项目',
      bidAnalysisTasks: { scoring: { label: '评分要求', status: 'success', content: '技术评分：实施方案 10 分' } },
      globalFacts: [{ title: '投标人', content: '投标人名称：示例公司' }],
      outline: [{ id: '1', title: '商务部分', children: [{ id: '1.1', title: '技术方案', contentMode: 'ai-generate' }] }],
    },
  });
  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /技术要求点对点应答表/);
  assert.match(messages[1].content, /\| 序号 \| 评审因素\/条款 \| 招标要求 \| 响应说明 \| 页码 \|/);
  assert.match(messages[1].content, /技术评分：实施方案 10 分/);
  assert.match(messages[1].content, /投标人名称：示例公司/);
  assert.match(messages[1].content, /仅输出一张 Markdown 表格/);
  assert.match(messages[1].content, /【待填写：页码】/);
});

test('buildBusinessTableMessages: bid-opening-summary 与 priced-boq 使用各自固定表头', () => {
  const opening = buildBusinessTableMessages({ leaf: { id: 'a', title: '开标一览表', contentMode: 'bid-opening-summary' }, context: {} });
  assert.match(opening[1].content, /\| 序号 \| 项目名称 \| 投标总价（元） \| 工期\/交货期 \| 质保期 \| 备注 \|/);
  assert.match(opening[1].content, /【待填写：投标总价】/);
  const boq = buildBusinessTableMessages({ leaf: { id: 'b', title: '已标价工程量清单', contentMode: 'priced-boq' }, context: {} });
  assert.match(boq[1].content, /\| 序号 \| 项目编码 \| 项目名称 \| 项目特征描述 \| 计量单位 \| 工程量 \| 综合单价（元） \| 合价（元） \|/);
});

test('normalizeBusinessTableMarkdown: 去除代码块围栏并校验表格', () => {
  const raw = '```markdown\n| 序号 | 名称 |\n| --- | --- |\n| 1 | 示例 |\n```';
  assert.equal(normalizeBusinessTableMarkdown(raw), '| 序号 | 名称 |\n| --- | --- |\n| 1 | 示例 |');
  assert.throws(() => normalizeBusinessTableMarkdown('这是一段说明文字，没有表格'), /不是有效的 Markdown 表格/);
});

test('buildBusinessTableMessages: 新增商务表类型与标段/包信息注入', () => {
  const context = { bidSectionMode: 'multiple', selectedSectionTitle: '第三标段' };
  const itemized = buildBusinessTableMessages({ leaf: { id: 'a', title: '开标分项一览表', contentMode: 'itemized-pricing' }, context });
  assert.match(itemized[1].content, /开标分项一览表/);
  assert.match(itemized[1].content, /\| 序号 \| 分项名称 \|/);
  assert.match(itemized[1].content, /第三标段/);
  const energy = buildBusinessTableMessages({ leaf: { id: 'b', title: '节能环保产品清单', contentMode: 'energy-eco-list' }, context });
  assert.match(energy[1].content, /节能环保产品清单/);
  assert.match(energy[1].content, /认证证书编号/);
  const config = buildBusinessTableMessages({ leaf: { id: 'c', title: '投标产品配置清单', contentMode: 'product-config-list' }, context });
  assert.match(config[1].content, /投标产品配置清单/);
  assert.match(config[1].content, /技术参数\/配置说明/);
});

test('generateBusinessTableContent: 调用 chat 并返回规范化表格', async () => {
  const requests: Array<Record<string, unknown>> = [];
  const content = await generateBusinessTableContent(
    { leaf: { id: '2.1', title: '开标一览表', contentMode: 'bid-opening-summary' }, context: { projectOverview: '某项目' } },
    async (request) => {
      requests.push(request);
      return '| 序号 | 项目名称 | 投标总价（元） | 工期/交货期 | 质保期 | 备注 |\n| --- | --- | --- | --- | --- | --- |\n| 1 | 某项目 | 【待填写：投标总价】 | 【待填写：工期/交货期】 | 【待填写：质保期】 | |';
    },
  );
  assert.equal(requests.length, 1);
  assert.equal((requests[0].messages as unknown[]).length, 2);
  assert.match(content, /^\| 序号 \| 项目名称 \|/);
  assert.match(content, /【待填写：投标总价】/);
});
