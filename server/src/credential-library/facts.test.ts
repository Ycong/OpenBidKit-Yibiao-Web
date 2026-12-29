import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCredentialFacts,
  formatCredentialFactsForPrompt,
  formatCredentialFactsMarkdown,
  hasCredentialFacts,
  selectCredentialFactSections,
  summarizeCredentialFacts,
  type CredentialFactsSnapshot,
} from './facts';
import { runTenderGlobalFactsExtraction } from '../tasks/utils/globalFactsHelpers';

const snapshot: CredentialFactsSnapshot = {
  profile: {
    companyName: '示例建设有限公司',
    unifiedSocialCreditCode: '91110000000000000X',
    phone: '13800000000',
    legalRepresentative: '张三',
    registeredCapital: '1000万元',
    address: '示例市示例路 1 号',
    businessScope: '房屋建筑工程施工',
    industry: '建筑业',
    companyType: '有限责任公司',
    companyIntro: '示例公司简介',
    bankAccountNumber: '6222000000000000',
    lastYearRevenue: '1200',
  },
  certificates: [
    { name: '建筑工程施工总承包', number: 'D123456', validityMode: 'range', validFrom: '2024-01-01', validTo: '2027-12-31' },
    { name: '安全生产许可证', number: 'A1', validityMode: 'long-term', validFrom: '', validTo: '' },
  ],
  employees: [
    {
      name: '李四',
      position: '项目经理',
      professionalTitle: '高级工程师',
      phone: '13900000000',
      idNumber: '110101199001010000',
      education: '本科',
      major: '土木工程',
      introduction: '十年项目管理经验',
    },
  ],
  projects: [
    {
      projectName: '示例办公楼项目',
      customerName: '示例客户',
      projectType: 'construction',
      projectManager: '李四',
      contractAmount: '500万元',
      startDate: '2023-01-01',
      endDate: '2024-01-01',
      introduction: '完成主体结构施工',
    },
  ],
};

test('buildCredentialFacts: 沿用桌面白名单字段，过滤联系方式/证件号/财务信息', () => {
  const facts = buildCredentialFacts(snapshot);
  const basic = facts.基本信息 as Record<string, string>;
  assert.equal(basic.公司名称, '示例建设有限公司');
  assert.equal(basic.法定代表人, '张三');
  assert.equal(basic.注册资本, '1000万元');
  assert.equal(basic.公司介绍, '示例公司简介');
  for (const key of ['电话', '统一社会信用代码', '银行账号', '上年度营业收入（万元）']) {
    assert.equal(key in basic, false);
  }
  assert.deepEqual(facts.资质, [
    { 名称: '建筑工程施工总承包', 编号: 'D123456', 有效期: '2024-01-01 至 2027-12-31' },
    { 名称: '安全生产许可证', 编号: 'A1', 有效期: '长期' },
  ]);
  assert.deepEqual(facts.员工, [
    { 姓名: '李四', 职务: '项目经理', 职称: '高级工程师', 学历: '本科', 专业: '土木工程', 人员简介: '十年项目管理经验' },
  ]);
  assert.deepEqual(facts.业绩, [
    {
      项目名称: '示例办公楼项目',
      客户名称: '示例客户',
      项目类型: '工程',
      项目负责人: '李四',
      合同金额: '500万元',
      开始日期: '2023-01-01',
      结束日期: '2024-01-01',
      项目介绍: '完成主体结构施工',
    },
  ]);
});

test('buildCredentialFacts: 空资信库返回空对象，提示词不提及资信库', () => {
  for (const empty of [{}, null, undefined, { profile: {}, certificates: [], employees: [], projects: [] }]) {
    const facts = buildCredentialFacts(empty as CredentialFactsSnapshot | null | undefined);
    assert.deepEqual(facts, {});
    assert.equal(hasCredentialFacts(facts), false);
    assert.deepEqual(summarizeCredentialFacts(facts), []);
  }
  const facts = buildCredentialFacts({ certificates: [{ name: '仅有名称' }] });
  assert.deepEqual(facts, { 资质: [{ 名称: '仅有名称' }] });
});

test('旧公司资质只有到期日时保留到期信息，不丢资质', () => {
  const facts = buildCredentialFacts({ certificates: [{ name: '旧资质', validTo: '2026-06-30' }] });
  assert.deepEqual(facts.资质, [{ 名称: '旧资质', 有效期: '至 2026-06-30' }]);
});

test('selectCredentialFactSections: 默认全部，可按前端选择过滤，空数组表示不引用', () => {
  const facts = buildCredentialFacts(snapshot);
  assert.deepEqual(Object.keys(selectCredentialFactSections(facts)), ['基本信息', '资质', '员工', '业绩']);
  assert.deepEqual(Object.keys(selectCredentialFactSections(facts, ['业绩', '员工', '不存在'])), ['员工', '业绩']);
  assert.deepEqual(selectCredentialFactSections(facts, []), {});
  assert.equal(hasCredentialFacts(selectCredentialFactSections(facts, [])), false);
});

test('formatCredentialFactsMarkdown / ForPrompt 输出可供插入与提示词注入的文本', () => {
  const facts = buildCredentialFacts(snapshot);
  const markdown = formatCredentialFactsMarkdown(facts);
  assert.match(markdown, /### 基本信息/);
  assert.match(markdown, /- 公司名称：示例建设有限公司；法定代表人：张三/);
  assert.match(markdown, /### 业绩/);
  assert.match(markdown, /- 项目名称：示例办公楼项目/);
  const prompt = formatCredentialFactsForPrompt(facts);
  assert.match(prompt, /用户资信库/);
  assert.match(prompt, /示例建设有限公司/);
  assert.doesNotMatch(prompt, /13800000000/);
  const summaries = summarizeCredentialFacts(facts);
  assert.deepEqual(summaries.map((item) => [item.key, item.count]), [
    ['基本信息', 8],
    ['资质', 2],
    ['员工', 1],
    ['业绩', 1],
  ]);
});

test('全局事实分段提示词注入 credentialFactsText（服务端提示词贯通）', async () => {
  const facts = buildCredentialFacts(snapshot);
  const credentialFactsText = formatCredentialFactsForPrompt(facts);
  const captured: Array<Array<{ role: string; content: string }>> = [];
  const aiService = {
    collectJsonResponse: async (options: Record<string, unknown>) => {
      captured.push(options.messages as Array<{ role: string; content: string }>);
      return { groups: [{ id: 'service_term', title: '服务期限', content: '- 服务期限：二年。' }] };
    },
  };
  const context = {
    projectOverview: '项目概述',
    outlineData: { outline: [{ id: 'n1', title: '服务方案' }] },
    bidAnalysisFactsText: '关键解析结果',
    knowledgeItems: [],
    sectionHint: '',
    isExpansionWorkflow: false,
    credentialFactsText,
  };
  const logs: string[] = [];
  await runTenderGlobalFactsExtraction(
    aiService as never,
    context,
    '招标文件：服务期限：二年。投标人须提供有效营业执照。',
    async (message) => { logs.push(message); },
  );
  assert.ok(captured.length >= 1);
  const joined = captured[0].map((message) => message.content).join('\n');
  assert.match(joined, /用户资信库（投标人自身资料/);
  assert.match(joined, /示例建设有限公司/);
  assert.match(joined, /李四/);
  assert.match(captured[0].map((message) => message.content).join('\n'), /服务期限：二年/);
});

test('未提供 credentialFactsText 时提示词保持原样（不影响既有任务）', async () => {
  const captured: Array<Array<{ role: string; content: string }>> = [];
  const aiService = {
    collectJsonResponse: async (options: Record<string, unknown>) => {
      captured.push(options.messages as Array<{ role: string; content: string }>);
      return { groups: [{ id: 'service_term', title: '服务期限', content: '- 服务期限：二年。' }] };
    },
  };
  await runTenderGlobalFactsExtraction(
    aiService as never,
    {
      projectOverview: '项目概述',
      outlineData: { outline: [] },
      bidAnalysisFactsText: '解析结果',
      knowledgeItems: [],
      sectionHint: '',
      isExpansionWorkflow: false,
    },
    '招标文件：服务期限：二年。',
    async () => undefined,
  );
  assert.equal(captured[0].some((message) => /用户资信库/.test(message.content)), false);
});
