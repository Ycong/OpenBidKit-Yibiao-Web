import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANALYSIS_FIELDS,
  OUTLINE_TEMPLATES,
  analysisToMarkdown,
  buildAnalysisSystemPrompt,
  buildOutlineAdjustmentUserPrompt,
  buildOutlineGenerationUserPrompt,
  buildOutlineTemplateMarkdown,
  buildParametersUserInstruction,
  formatProjectInfo,
  renderOutlineForPrompt,
} from './prompts';

test('可研提示词：七套大纲模板齐全且政府模板含标准章节', () => {
  assert.equal(Object.keys(OUTLINE_TEMPLATES).length, 7);
  assert.ok(OUTLINE_TEMPLATES.government.chapters.includes('项目投融资与财务方案'));
  assert.ok(OUTLINE_TEMPLATES.hi_tech.chapters.includes('数据要素与网络安全方案'));
  assert.equal(OUTLINE_TEMPLATES.commercial_realestate.suggestedChildren.length, 9);
  const markdown = buildOutlineTemplateMarkdown('unknown-template', 50000);
  assert.match(markdown, /政府投资项目通用大纲/);
  assert.match(markdown, /目标总字数约 50000 字/);
});

test('可研提示词：项目参数缺失使用【待补充】且不编造', () => {
  const text = formatProjectInfo({ projectName: '示例项目', projectType: 'enterprise' });
  assert.match(text, /项目名称：示例项目/);
  assert.match(text, /项目类型：企业投资项目/);
  assert.match(text, /所属行业：【待补充】/);
  assert.match(text, /总投资：【待补充】/);
  assert.match(buildAnalysisSystemPrompt(), /不得编造/);
});

test('可研提示词：资料分析固定九板块，缺失资料给兜底提示', () => {
  assert.equal(ANALYSIS_FIELDS.length, 9);
  const markdown = analysisToMarkdown({ project_overview: '项目位于某地。' });
  assert.match(markdown, /## 项目概况\n\n项目位于某地。/);
  assert.match(markdown, /## 缺失资料清单\n\n- 【待补充】/);
  assert.match(markdown, /【待补充】现有资料未提供足够信息/);
});

test('可研提示词：目录生成与调整提示包含资料、目标字数和知识库约束', () => {
  const generation = buildOutlineGenerationUserPrompt({
    projectInfo: { projectName: '示例项目' },
    analysisMarkdown: '资料分析正文',
    outlineTemplate: 'government',
    targetWords: 45000,
    knowledgeCatalog: JSON.stringify([{ id: 'doc1::item1', title: '案例', resume: '简介' }]),
  });
  assert.match(generation, /项目名称：示例项目/);
  assert.match(generation, /资料分析正文/);
  assert.match(generation, /目标总字数约 45000 字/);
  assert.match(generation, /doc1::item1/);
  assert.match(generation, /只返回 JSON/);

  const adjustment = buildOutlineAdjustmentUserPrompt({
    requirement: '把概述合并为两节',
    outline: { outline: [{ id: '1', title: '概述', description: '说明', children: [{ id: '1.1', title: '项目概况', description: '' }] }] },
    targetWords: 30000,
  });
  assert.match(adjustment, /把概述合并为两节/);
  assert.match(adjustment, /"id": "1.1"/);
  assert.match(adjustment, /summary/);
});

test('可研提示词：关键参数规则与目录渲染', () => {
  assert.match(buildParametersUserInstruction(), /【待补充】/);
  assert.match(buildParametersUserInstruction(), /不自动计算 NPV/);
  const rendered = renderOutlineForPrompt([
    { title: '概述', description: '总述', children: [{ title: '项目概况', description: '本节重点' }] },
  ]);
  assert.match(rendered, /^1 概述：总述\n1\.1 项目概况：本节重点/);
});
