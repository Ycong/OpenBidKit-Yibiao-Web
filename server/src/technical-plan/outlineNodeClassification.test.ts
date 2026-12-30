import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLASSIFICATION_OUTPUT_FILE,
  FULL_OUTLINE_INPUT_FILE,
  MARKDOWN_STRUCTURE_FILE,
  NODE_CLASSIFICATION_JSON_SCHEMA,
  UNCLASSIFIED_NODES_FILE,
  buildClassificationTargets,
  buildOutlineInput,
  buildOutlineSectionHint,
  collectNumberedLeaves,
  createClassificationPrompt,
  numberOutline,
  prepareTenderStructure,
  validateClassificationForAgent,
  validateClassificationOutput,
  type ClassificationTargetNode,
  type TenderStructure,
} from './outlineNodeClassification';
import type { ListBlocksSource } from '../openxml/service';

function block(index: number, text: string, empty = false): ListBlocksSource['blocks'][number] {
  return { index, kind: 'paragraph', heading: true, outline_level: 0, empty, text };
}

const targets = new Map<string, ClassificationTargetNode>([
  ['n1', { node_id: 'n1', number: '1', title: '投标函', description: '投标函格式', parent_titles: [] }],
  ['n2', { node_id: 'n2', number: '2', title: '评分因素页码检索表', description: '', parent_titles: [] }],
]);

function singleSourceStructure(): Pick<TenderStructure, 'units' | 'multipleSources'> {
  return {
    units: new Map([['招标原文（带行号）.md', {
      kind: 'lines',
      min: 1,
      end: 20,
      entries: [{ position: 1, text: '# 招标文件' }],
    }]]),
    multipleSources: false,
  };
}

test('节点分类：numberOutline 前置页/目录不编号，buildOutlineInput 带待分类标记', () => {
  const numbered = numberOutline([
    { id: 'toc', title: '目录', contentMode: 'directory-generate' },
    { id: '1', title: '投标函', contentMode: 'unclassified' },
    {
      id: '2',
      title: '技术方案',
      contentMode: 'ai-generate',
      children: [{ id: '2.1', title: '项目理解', contentMode: 'ai-generate' }],
    },
  ]);
  assert.deepEqual(numbered.map((item) => item.number), ['', '1', '2']);
  assert.equal((numbered[2].children as any[] | undefined)?.[0]?.number, '2.1');
  const text = buildOutlineInput(numbered);
  assert.match(text, /- 目录（目录生成）/);
  assert.match(text, /- 1 投标函（待分类）/);
  assert.match(text, /- 2 技术方案\n  - 2\.1 项目理解（通用AI生成）/);
  const leaves = collectNumberedLeaves(numbered);
  assert.equal(leaves.length, 3);
  assert.deepEqual(leaves[2].path, ['技术方案', '项目理解']);
});

test('节点分类：buildClassificationTargets 只挑 unclassified 叶子并统计既有唯一性节点', () => {
  const result = buildClassificationTargets([
    { id: 'd', title: '目录', contentMode: 'directory-generate' },
    {
      id: 'p',
      title: '技术方案',
      children: [
        { id: 'a', title: '投标函', contentMode: 'unclassified', description: '说明' },
        { id: 'b', title: '工程量清单', contentMode: 'priced-boq' },
      ],
    },
  ]);
  assert.equal(result.targetNodes.length, 1);
  assert.deepEqual(result.targetNodes[0], {
    node_id: 'a', number: '1.1', title: '投标函', description: '说明', parent_titles: ['技术方案'],
  });
  assert.deepEqual(result.existingSpecialCounts, { directoryGenerate: 1, pricedBoq: 1 });
  assert.ok(result.targetNodeMap.has('a'));
  assert.equal(result.existingLeaves.length, 3);
});

test('节点分类：prepareTenderStructure 合并 Word 块结构与无 Word 原件 Markdown，多来源标记', async () => {
  const structure = await prepareTenderStructure({
    projectId: 7,
    store: {
      listTenderSourceDocxRelativePaths: async () => ['technical-plan/tender-originals/a.docx', 'technical-plan/tender-originals/b.docx'],
      listTenderSourceFiles: async () => [
        { id: '1', fileName: 'A.docx', sourceDocxPath: 'technical-plan/tender-originals/a.docx' },
        { id: '2', fileName: 'B.docx', sourceDocxPath: 'technical-plan/tender-originals/b.docx' },
        { id: '3', fileName: 'C.pdf' },
      ],
      readTenderSourceMarkdown: async (_projectId, sourceId) => sourceId === '3' ? '# 补充文件\n正文' : '',
      readTenderMarkdown: async () => '',
    },
    openXmlService: {
      listBlocks: async () => ({
        sources: [
          { path: 'technical-plan/tender-originals/a.docx', blocks: [block(0, '投标函'), block(1, '正文'), block(2, '', true)] },
          { path: 'technical-plan/tender-originals/b.docx', blocks: [block(0, '规则表'), block(5, '评分表')] },
        ],
        blockCount: 5,
      }),
    },
  });
  assert.equal(structure.multipleSources, true);
  assert.equal(structure.units.size, 3);
  const blocksFile = structure.files.find((file) => file.path === '招标原文结构.txt');
  assert.match(blocksFile?.content || '', /原件：technical-plan\/tender-originals\/a\.docx（共 3 块）/);
  assert.match(blocksFile?.content || '', /\[标题1\]/);
  assert.equal(structure.units.get('technical-plan/tender-originals/a.docx')?.end, 3);
  const lines = structure.units.get(MARKDOWN_STRUCTURE_FILE);
  assert.equal(lines?.kind, 'lines');
  assert.ok(lines && lines.end >= 4);
  assert.match(structure.files.find((file) => file.path === MARKDOWN_STRUCTURE_FILE)?.content || '', /【文件：C\.pdf】/);
  assert.match(structure.files.find((file) => file.path === MARKDOWN_STRUCTURE_FILE)?.content || '', /L000003 \| 正文/);

  const markdownOnly = await prepareTenderStructure({
    projectId: 8,
    store: {
      listTenderSourceDocxRelativePaths: async () => [],
      listTenderSourceFiles: async () => [],
      readTenderSourceMarkdown: async () => '',
      readTenderMarkdown: async () => '# 招标文件\n正文',
    },
    openXmlService: { listBlocks: async () => ({ sources: [], blockCount: 0 }) },
  });
  assert.equal(markdownOnly.multipleSources, false);
  assert.equal(markdownOnly.units.size, 1);
  assert.equal(markdownOnly.units.get(MARKDOWN_STRUCTURE_FILE)?.kind, 'lines');
  assert.match(markdownOnly.files[0].content, /L000001 \| # 招标文件/);
  await assert.rejects(() => prepareTenderStructure({
    projectId: 8,
    store: {
      listTenderSourceDocxRelativePaths: async () => [],
      listTenderSourceFiles: async () => [],
      readTenderSourceMarkdown: async () => '',
      readTenderMarkdown: async () => '   ',
    },
    openXmlService: { listBlocks: async () => ({ sources: [], blockCount: 0 }) },
  }), /请先导入招标文件/);
});

test('节点分类：createClassificationPrompt 注入来源规则、成册限制与唯一性约束', () => {
  const structure: TenderStructure = {
    files: [],
    units: new Map([
      ['招标原文结构.txt', { kind: 'blocks', min: 0, end: 10, entries: [] }],
      ['a.docx', { kind: 'blocks', min: 0, end: 8, entries: [] }],
      ['b.docx', { kind: 'blocks', min: 0, end: 7, entries: [] }],
    ]),
    multipleSources: true,
  };
  const prompt = createClassificationPrompt({
    structure,
    outlineMode: 'standalone-technical',
    sectionHint: '当前投标范围：标段/包「一标段」',
    existingSpecialCounts: { directoryGenerate: 1, pricedBoq: 2 },
  });
  assert.match(prompt, /当前投标范围：标段\/包「一标段」/);
  assert.match(prompt, /招标原文结构\.txt/);
  assert.match(prompt, /a\.docx、b\.docx/);
  assert.match(prompt, /技术文件独立成册/);
  assert.match(prompt, /当前已有 1 个/);
  assert.match(prompt, /当前已有 2 个/);
  assert.match(prompt, /rule_basis/);
  assert.match(prompt, new RegExp(UNCLASSIFIED_NODES_FILE.replace('.', '\\.')));
  assert.match(prompt, new RegExp(CLASSIFICATION_OUTPUT_FILE.replace('.', '\\.')));
  assert.match(prompt, new RegExp(FULL_OUTLINE_INPUT_FILE.replace('.', '\\.')));
  const hint = buildOutlineSectionHint({
    bidSectionMode: 'multiple',
    tenderFile: { selectedSectionId: 's1', selectedSectionTitle: '一标段' },
    bidSections: [{ id: 's1', title: '一标段' }],
  });
  assert.match(hint, /标段\/包「一标段」/);
  assert.equal(buildOutlineSectionHint({ bidSectionMode: 'single', tenderFile: { selectedSectionId: 's1' } }), '');
});

test('节点分类：validateClassificationOutput 合法结果、覆盖/范围/唯一性校验', () => {
  const structure = singleSourceStructure();
  const validContent = JSON.stringify({
    items: [
      { node_id: 'n1', content_mode: 'template-fill', source: { start: 1, end: 3 } },
      { node_id: 'n2', content_mode: 'rule-page', rule_basis: 'both', source: null },
    ],
  });
  const valid = validateClassificationOutput(validContent, {
    targetNodeMap: targets,
    existingLeaves: [
      { id: 'n1', number: '1', title: '投标函' },
      { id: 'n2', number: '2', title: '评分因素页码检索表' },
    ],
    structure,
  });
  assert.equal(valid.issues.length, 0);
  assert.deepEqual(valid.value, {
    items: [
      { node_id: 'n1', content_mode: 'template-fill', source: { start: 1, end: 3 } },
      { node_id: 'n2', content_mode: 'rule-page', rule_basis: 'both', source: null },
    ],
  });
  const agentValue = validateClassificationForAgent(validContent, {
    targetNodeMap: targets,
    existingLeaves: [],
    outlineMode: 'response-file',
    structure,
  });
  assert.equal(agentValue.items.length, 2);
  assert.throws(
    () => validateClassificationForAgent('{}', {
      targetNodeMap: targets,
      existingLeaves: [],
      structure,
    }),
    /不符合结构要求/,
  );

  assert.match(validateClassificationOutput('', { targetNodeMap: targets, existingLeaves: [], structure }).issues[0].message, /内容为空/);
  assert.match(validateClassificationOutput('{bad', { targetNodeMap: targets, existingLeaves: [], structure }).issues[0].message, /不是合法 JSON/);
  assert.match(validateClassificationOutput(JSON.stringify({
    items: [{ node_id: 'unknown', content_mode: 'template-fill', source: null }],
  }), { targetNodeMap: targets, existingLeaves: [], structure }).issues[0].message, /未知或无需分类/);
  assert.equal(validateClassificationOutput(JSON.stringify({
    items: [
      { node_id: 'n1', content_mode: 'template-fill', source: null },
      { node_id: 'n1', content_mode: 'template-fill', source: null },
    ],
  }), { targetNodeMap: targets, existingLeaves: [], structure }).issues.some((issue) => issue.message.includes('重复出现')), true);
  assert.equal(validateClassificationOutput(JSON.stringify({
    items: [{ node_id: 'n1', content_mode: 'template-fill', source: null }],
  }), { targetNodeMap: targets, existingLeaves: [], structure }).issues.some((issue) => issue.message.includes('遗漏了待分类节点')), true);

  const standalone = validateClassificationOutput(JSON.stringify({
    items: [
      { node_id: 'n1', content_mode: 'template-fill', source: null },
      { node_id: 'n2', content_mode: 'rule-page', rule_basis: 'both', source: null },
    ],
  }), { targetNodeMap: targets, existingLeaves: [], outlineMode: 'standalone-technical', structure });
  assert.ok(standalone.issues.some((issue) => issue.message.includes('不能分类为 template-fill')));
  const badBasis = validateClassificationOutput(JSON.stringify({
    items: [
      { node_id: 'n1', content_mode: 'template-fill', rule_basis: 'both', source: null },
      { node_id: 'n2', content_mode: 'rule-page', rule_basis: 'both', source: null },
    ],
  }), { targetNodeMap: targets, existingLeaves: [], structure });
  assert.ok(badBasis.issues.some((issue) => issue.message.includes('不得携带 rule_basis')));
  const missingBasis = validateClassificationOutput(JSON.stringify({
    items: [
      { node_id: 'n1', content_mode: 'template-fill', source: null },
      { node_id: 'n2', content_mode: 'rule-page', source: null },
    ],
  }), { targetNodeMap: targets, existingLeaves: [], structure });
  assert.ok(missingBasis.issues.some((issue) => issue.message.includes('rule_basis')));

  const multiStructure: Pick<TenderStructure, 'units' | 'multipleSources'> = {
    units: new Map([
      ['a.docx', { kind: 'blocks', min: 0, end: 5, entries: [] }],
      ['b.docx', { kind: 'blocks', min: 0, end: 4, entries: [] }],
    ]),
    multipleSources: true,
  };
  const invalidSource = validateClassificationOutput(JSON.stringify({
    items: [
      { node_id: 'n1', content_mode: 'template-fill', source: { start: 1, end: 2 } },
      { node_id: 'n2', content_mode: 'rule-page', rule_basis: 'both', source: { start: 0, end: 9, source: 'b.docx' } },
    ],
  }), { targetNodeMap: targets, existingLeaves: [], structure: multiStructure });
  assert.ok(invalidSource.issues.some((issue) => issue.message.includes('必须指定 source.source')));
  assert.ok(invalidSource.issues.some((issue) => issue.message.includes('超出原文范围')));
  const normalizedMulti = validateClassificationOutput(JSON.stringify({
    items: [
      { node_id: 'n1', content_mode: 'template-fill', source: { start: 1, end: 2, source: 'b.docx' } },
      { node_id: 'n2', content_mode: 'rule-page', rule_basis: 'both', source: null },
    ],
  }), { targetNodeMap: targets, existingLeaves: [], structure: multiStructure });
  assert.deepEqual(normalizedMulti.value?.items[0].source, { start: 1, end: 2, source: 'b.docx' });

  const uniqueness = validateClassificationOutput(JSON.stringify({
    items: [
      { node_id: 'n1', content_mode: 'directory-generate', source: null },
      { node_id: 'n2', content_mode: 'priced-boq', source: null },
    ],
  }), {
    targetNodeMap: targets,
    existingLeaves: [
      { id: 'n1', number: '1', title: '投标函', contentMode: 'unclassified' },
      { id: 'n2', number: '2', title: '评分因素页码检索表', contentMode: 'unclassified' },
      { id: 'old', number: '0', title: '已有目录', contentMode: 'directory-generate' },
      { id: 'old2', number: '0.1', title: '已有清单', content_mode: 'priced-boq' },
    ],
    structure,
  });
  assert.ok(uniqueness.issues.some((issue) => issue.message.includes('最多只能有 1 个 content_mode="directory-generate"')));
  assert.ok(uniqueness.issues.some((issue) => issue.message.includes('最多只能有 1 个 content_mode="priced-boq"')));
  assert.ok(NODE_CLASSIFICATION_JSON_SCHEMA);
});
