// 目录待分类节点自动分类（移植自桌面 electron/services/outlineNodeClassificationTask.cjs）：
// 用户在目录中新增/调整的叶子标记为 unclassified，本任务结合完整目录上下文与招标原文结构，
// 由 Agent 输出每个待分类叶子的正式 content_mode、rule_basis（仅 rule-page）和 source 位置。
import Ajv from 'ajv';
import { createWorkspacePaths } from '../document/paths';
import { numberMarkdownLines } from '../tasks/utils/bidSectionHelpers';
import { CONTENT_MODE_RULES } from '../tasks/utils/formatOutlineGeneration';
import {
  OUTLINE_CONTENT_MODES,
  OUTLINE_CONTENT_MODE_LABELS,
  RULE_BASES,
  UNCLASSIFIED_CONTENT_MODE,
  type ModeFilterableItem,
} from './outlineModes';
import type { ListBlocksSource, OpenXmlHelperService } from '../openxml/service';

export const CLASSIFICATION_OUTPUT_FILE = 'node-classifications.json';
export const FULL_OUTLINE_INPUT_FILE = '当前完整目录树.md';
export const UNCLASSIFIED_NODES_FILE = '待分类节点清单.json';
export const AGENT_BLOCKS_FILE = '招标原文结构.txt';
export const MARKDOWN_STRUCTURE_FILE = '招标原文（带行号）.md';

export const STANDALONE_TECHNICAL_ALLOWED_MODES = new Set<string>([
  'ai-generate',
  'engineering-appendix',
  'directory-generate',
  'manual-fill',
]);

const CLASSIFICATION_CONTENT_MODES: string[] = OUTLINE_CONTENT_MODES.filter((mode) => mode !== UNCLASSIFIED_CONTENT_MODE);
const RULE_BASIS_RULE = 'rule-page 叶子必须填写 rule_basis：technical 表示应答技术要求/技术评分项，business 表示应答商务要求/商务评分项，both 表示同时涵盖技术与商务；其他叶子不得携带 rule_basis。';
const LEAF_CATEGORY_RULE = `${CONTENT_MODE_RULES}\n${RULE_BASIS_RULE}`;

const SOURCE_RANGE_SCHEMA = {
  type: 'object',
  required: ['start', 'end'],
  additionalProperties: false,
  properties: {
    source: { type: 'string', minLength: 1 },
    start: { type: 'integer', minimum: 0 },
    end: { type: 'integer', minimum: 1 },
  },
};

export const NODE_CLASSIFICATION_JSON_SCHEMA = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['node_id', 'content_mode', 'source'],
        additionalProperties: false,
        properties: {
          node_id: { type: 'string', minLength: 1 },
          content_mode: { type: 'string', enum: CLASSIFICATION_CONTENT_MODES },
          rule_basis: { type: 'string', enum: [...RULE_BASES] },
          source: { anyOf: [SOURCE_RANGE_SCHEMA, { type: 'null' }] },
        },
        allOf: [
          {
            if: { properties: { content_mode: { const: 'rule-page' } }, required: ['content_mode'] },
            then: { properties: { rule_basis: { type: 'string', enum: [...RULE_BASES] } }, required: ['rule_basis'] },
          },
        ],
      },
    },
  },
};

const ajv = new Ajv({ allErrors: true, strict: true });
const validateSchema = ajv.compile(NODE_CLASSIFICATION_JSON_SCHEMA);

export interface TenderStructureUnit {
  kind: 'blocks' | 'lines';
  min: number;
  end: number;
  entries: Array<{ position: number; text: string }>;
}

export interface TenderStructure {
  files: Array<{ path: string; content: string }>;
  units: Map<string, TenderStructureUnit>;
  multipleSources: boolean;
}

export interface TenderStructureStore {
  listTenderSourceDocxRelativePaths(projectId: number): Promise<string[]>;
  listTenderSourceFiles(projectId: number): Promise<Array<{ id: string; fileName?: string; sourceDocxPath?: string }>>;
  readTenderSourceMarkdown(projectId: number, sourceId: string): Promise<string>;
  readTenderMarkdown(projectId: number): Promise<string>;
}

export interface ClassificationTargetNode {
  node_id: string;
  number: string;
  title: string;
  description: string;
  parent_titles: string[];
}

export interface ClassificationIssue {
  severity: 'blocking' | 'quality' | string;
  message: string;
  file?: string;
  path?: string;
}

export interface ClassificationOutputItem {
  node_id: string;
  content_mode: string;
  rule_basis?: string;
  source: { start: number; end: number; source?: string } | null;
}

export interface ClassificationResult {
  value: { items: ClassificationOutputItem[] } | null;
  issues: ClassificationIssue[];
}

export function normalizeSourcePath(value: unknown): string {
  return String(value || '').trim().replace(/\\/g, '/');
}

function contentModeOf(item: Record<string, unknown>): string {
  return String(item.contentMode ?? item.content_mode ?? '');
}

function isDirectoryGenerateLeaf(item: Record<string, unknown>): boolean {
  return Boolean(item && !(Array.isArray(item.children) && item.children.length)
    && contentModeOf(item) === 'directory-generate');
}

/** 按树位置编号（前置页/目录生成叶子不编号），不修改节点身份。 */
export function numberOutline<T extends Record<string, unknown>>(items: T[], prefix = ''): Array<T & { number: string }> {
  const list = items || [];
  const tocTopIndex = prefix ? -1 : list.findIndex((item) => isDirectoryGenerateLeaf(item));
  function assign(nodes: T[], parentPrefix: string, isFrontSubtree: boolean): Array<T & { number: string }> {
    let seq = 0;
    return (nodes || []).map((item, index) => {
      const children = Array.isArray(item.children) ? item.children as T[] : [];
      const isFront = isFrontSubtree || (!parentPrefix && tocTopIndex >= 0 && index <= tocTopIndex);
      const skipNumber = isFront || isDirectoryGenerateLeaf(item);
      let number = '';
      if (!skipNumber) {
        seq += 1;
        number = parentPrefix ? `${parentPrefix}.${seq}` : String(seq);
      }
      return {
        ...item,
        number,
        ...(children.length ? { children: assign(children, number, isFront) } : {}),
      };
    });
  }
  return assign(list, prefix, false);
}

export function buildOutlineInput(outline: Array<Record<string, unknown>>): string {
  const lines: string[] = [];
  const visit = (items: Array<Record<string, unknown>>, depth: number) => {
    for (const item of items || []) {
      const children = Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : [];
      const mode = children.length
        ? ''
        : `（${OUTLINE_CONTENT_MODE_LABELS[contentModeOf(item) as keyof typeof OUTLINE_CONTENT_MODE_LABELS] || contentModeOf(item) || '待分类'}）`;
      const description = String(item.description ?? '').trim();
      const label = item.number
        ? `${item.number} ${item.title}`
        : isDirectoryGenerateLeaf(item)
          ? item.title
          : `${item.title}（前置页，不编号）`;
      lines.push(`${'  '.repeat(depth)}- ${label}${mode}${description ? `：${description}` : ''}`);
      visit(children, depth + 1);
    }
  };
  visit(numberOutline(outline), 0);
  return lines.join('\n');
}

export function collectNumberedLeaves(
  items: Array<Record<string, unknown>>,
  parentTitles: string[] = [],
  leaves: Array<{ item: Record<string, unknown>; path: string[] }> = [],
): Array<{ item: Record<string, unknown>; path: string[] }> {
  for (const item of items || []) {
    const titles = [...parentTitles, String(item.title || '')];
    const children = Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : [];
    if (children.length) collectNumberedLeaves(children, titles, leaves);
    else leaves.push({ item, path: titles });
  }
  return leaves;
}

function formatBlockOutline(sources: ListBlocksSource[]): string {
  const lines = ['每行一个非空原文块，格式为“块号 [标记] 文本”。[标题N] 表示原文标题（N 为大纲级别），[表格] 为整张表格的文字，[分页]、[分节] 表示该块带分页或分节；空块已省略，块号保持原值。'];
  for (const source of sources) {
    const blocks = source.blocks || [];
    lines.push('', `原件：${source.path}（共 ${blocks.length} 块）`);
    for (const block of blocks) {
      if (block.empty) continue;
      const level = Number(block.outline_level);
      const tags = [
        block.heading ? `[标题${level >= 0 && level < 9 ? level + 1 : ''}]` : '',
        block.kind === 'table' ? '[表格]' : '',
        block.page_break ? '[分页]' : '',
        block.section_break ? '[分节]' : '',
      ].join('');
      lines.push(`${block.index}${tags ? ` ${tags}` : ''} ${String(block.text || '').replace(/\s+/g, ' ').trim()}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * 准备招标原文结构：Word 原件用 list-blocks（位置为块号）；没有 Word 原件的文件使用带行号 Markdown（位置为行号）。
 * 多来源时 prompt 要求每条 source 显式指定来源。
 */
export async function prepareTenderStructure(input: {
  projectId: number;
  store: TenderStructureStore;
  openXmlService: Pick<OpenXmlHelperService, 'listBlocks'>;
  signal?: AbortSignal;
}): Promise<TenderStructure> {
  const { projectId, store, openXmlService, signal } = input;
  const files: TenderStructure['files'] = [];
  const units = new Map<string, TenderStructureUnit>();
  const docxSources = await store.listTenderSourceDocxRelativePaths(projectId);
  if (docxSources.length) {
    const workspaceDir = createWorkspacePaths(projectId).workspaceDir;
    const outline = await openXmlService.listBlocks(workspaceDir, docxSources, { signal });
    const sources = Array.isArray(outline.sources) ? outline.sources : [];
    files.push({ path: AGENT_BLOCKS_FILE, content: formatBlockOutline(sources) });
    for (const source of sources) {
      const blocks = Array.isArray(source.blocks) ? source.blocks : [];
      units.set(normalizeSourcePath(source.path), {
        kind: 'blocks',
        min: 0,
        end: blocks.reduce((max, block) => Math.max(max, Number(block.index) + 1), 0),
        entries: blocks
          .filter((block) => !block.empty && String(block.text || '').trim())
          .map((block) => ({ position: Number(block.index), text: String(block.text || '') })),
      });
    }
  }
  const allFiles = await store.listTenderSourceFiles(projectId);
  let markdown = '';
  if (docxSources.length && Array.isArray(allFiles) && allFiles.length) {
    const docxKeys = new Set([...units.keys()].map(normalizeSourcePath));
    const parts: string[] = [];
    for (const file of allFiles) {
      const docxPath = normalizeSourcePath(file.sourceDocxPath || '');
      if (docxPath && docxKeys.has(docxPath)) continue;
      const content = String(await store.readTenderSourceMarkdown(projectId, String(file.id || '')) || '').trim();
      if (content) parts.push(`【文件：${file.fileName || '招标文件'}】\n${content}`);
    }
    markdown = parts.join('\n\n');
  } else if (!docxSources.length) {
    markdown = String(await store.readTenderMarkdown(projectId) || '');
  }
  if (markdown.trim()) {
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    files.push({ path: MARKDOWN_STRUCTURE_FILE, content: numberMarkdownLines(markdown) });
    units.set(MARKDOWN_STRUCTURE_FILE, {
      kind: 'lines',
      min: 1,
      end: lines.length + 1,
      entries: lines
        .map((text, index) => ({ position: index + 1, text }))
        .filter((entry) => entry.text.trim()),
    });
  } else if (!docxSources.length) {
    throw new Error('请先导入招标文件，再识别目录分类');
  }
  return { files, units, multipleSources: units.size > 1 };
}

export function buildOutlineSectionHint(plan: Record<string, unknown>): string {
  const tenderFile = (plan.tenderFile || {}) as { selectedSectionId?: string; selectedSectionTitle?: string };
  const selectedSectionId = String(tenderFile.selectedSectionId || '');
  if (plan.bidSectionMode !== 'multiple' || !selectedSectionId) return '';
  const sections = Array.isArray(plan.bidSections) ? plan.bidSections as Array<Record<string, unknown>> : [];
  const selected = sections.find((section) => String(section.id || '') === selectedSectionId);
  const title = String(selected?.title || tenderFile.selectedSectionTitle || '').trim();
  return `当前投标范围：${title ? `标段/包「${title}」` : '已选标段'}。原文结构来自完整的招标原件，可能包含其他标段的内容；只提取当前标段适用的格式。`;
}

export function createClassificationPrompt(input: {
  structure: TenderStructure;
  outlineMode?: string;
  sectionHint?: string;
  existingSpecialCounts: { directoryGenerate: number; pricedBoq: number };
}): string {
  const { structure, outlineMode = 'response-file', sectionHint = '', existingSpecialCounts } = input;
  const hasBlocks = [...structure.units.values()].some((unit) => unit.kind === 'blocks');
  const hasLines = Boolean(structure.units.has(MARKDOWN_STRUCTURE_FILE));
  const structureDescriptions = [
    hasBlocks ? `- ${AGENT_BLOCKS_FILE}：招标 Word 原件的原文结构，每行格式为“块号 [标记] 文本”，位置编号取块号整数。` : '',
    hasLines ? `- ${MARKDOWN_STRUCTURE_FILE}：招标文件带行号正文，每行以“L+六位行号 |”开头，位置编号取行号整数（去掉前导 0）。` : '',
  ].filter(Boolean);
  const sourceRule = !structure.units.size
    ? '当前无招标原文结构文件，所有节点的 source 统一填 null。'
    : structure.multipleSources
      ? `原文来自多份文件：若该节点在招标原文格式章节中有对应的现成表单格式或附表原表，填写 source={"start":起始位置,"end":结束位置后一个位置,"source":"来源路径或文件名"}（可选来源：${[...structure.units.keys()].join('、')}）；若招标原件中没有该新增章节的现成格式样表（或属于纯技术方案自编正文），source 填 null。`
      : '原文只有一份来源：若该节点在招标原文格式章节中有对应的现成表单格式或附表原表，填写 source={"start":起始位置,"end":结束位置后一个位置}（start 含、end 不含，无需填 source.source 字段）；若招标原件中没有该新增章节的现成格式样表（或属于纯技术方案自编正文），source 填 null。';
  const modeConstraint = outlineMode === 'standalone-technical'
    ? `\n4. 当前项目成册模式为“技术文件独立成册（standalone-technical）”，仅允许使用以下分类：${[...STANDALONE_TECHNICAL_ALLOWED_MODES].join('、')}。`
    : '';
  const uniquenessHint = `\n${outlineMode === 'standalone-technical' ? '5' : '4'}. 全目录唯一性约束：合并既有已分类节点后，全目录 content_mode="directory-generate" 叶子总数最多 1 个（当前已有 ${existingSpecialCounts.directoryGenerate} 个），全目录 content_mode="priced-boq" 叶子总数最多 1 个（当前已有 ${existingSpecialCounts.pricedBoq} 个）。`;
  return `请只在当前工作目录内工作。已有材料足以判断，请自主完成分类，不要调用 ask-user。

任务：
用户在投标文件目录中手动新增或调整了部分叶子节点，这些节点当前处于“待分类”状态。请结合完整目录上下文与招标原文结构，为 ${UNCLASSIFIED_NODES_FILE} 中列出的每一个待分类叶子节点确定正式分类（content_mode）、规则应答依据（rule_basis，仅 rule-page 必填）以及在招标原文中的格式位置（source）。${sectionHint ? `\n${sectionHint}` : ''}

输入材料：
- ${FULL_OUTLINE_INPUT_FILE}：当前带编号的完整投标文件目录树（标为“（待分类）”的叶子即为本次需要分类的目标，其余已确定分类的节点仅供理解章节上下游语境，不要输出到结果中）。
- ${UNCLASSIFIED_NODES_FILE}：本次必须完成分类的全部目标叶子清单（含稳定 node_id、编号 number、标题 title、描述 description 与上级标题链 parent_titles）。
${structureDescriptions.join('\n')}

分类与字段规则：
1. ${LEAF_CATEGORY_RULE}
2. 覆盖要求：${CLASSIFICATION_OUTPUT_FILE} 的 items 数组必须且只能包含 ${UNCLASSIFIED_NODES_FILE} 中的全部 node_id，一一对应，不漏、不多、不重复，严禁修改 node_id。
3. source 位置规则：${sourceRule}${modeConstraint}${uniquenessHint}
${outlineMode === 'standalone-technical' ? '6' : '5'}. 将结果写入纯 JSON 文件 ${CLASSIFICATION_OUTPUT_FILE}（不要包裹 Markdown 代码块）。程序已为该文件预置 Schema，写入后请调用 json-validation 工具（只传 {"file_path":"${CLASSIFICATION_OUTPUT_FILE}"}）自检；如校验报错请先修正文件再结束。`;
}

export function validateClassificationOutput(
  content: unknown,
  input: {
    targetNodeMap: Map<string, ClassificationTargetNode>;
    existingLeaves: Array<Record<string, unknown>>;
    outlineMode?: string;
    structure: Pick<TenderStructure, 'units' | 'multipleSources'>;
  },
): ClassificationResult {
  const { targetNodeMap, existingLeaves, outlineMode = 'response-file', structure } = input;
  const text = String(content || '').trim();
  if (!text) {
    return {
      value: null,
      issues: [{ severity: 'blocking', file: CLASSIFICATION_OUTPUT_FILE, message: `${CLASSIFICATION_OUTPUT_FILE} 未写入或内容为空，请写入完整的 JSON` }],
    };
  }
  let parsed: { items?: any[] };
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return {
      value: null,
      issues: [{ severity: 'blocking', file: CLASSIFICATION_OUTPUT_FILE, message: `${CLASSIFICATION_OUTPUT_FILE} 不是合法 JSON：${error.message}` }],
    };
  }
  if (!validateSchema(parsed)) {
    return {
      value: null,
      issues: (validateSchema.errors || []).map((item) => ({
        severity: 'blocking' as const,
        file: CLASSIFICATION_OUTPUT_FILE,
        path: item.instancePath || '/',
        message: `${CLASSIFICATION_OUTPUT_FILE} 不符合结构要求：${item.instancePath || '/'} ${item.message}`,
      })),
    };
  }
  const issues: ClassificationIssue[] = [];
  const addIssue = (path: string, message: string) => issues.push({
    severity: 'blocking', file: CLASSIFICATION_OUTPUT_FILE, path, message,
  });
  const seenIds = new Set<string>();
  const normalizedItems: ClassificationOutputItem[] = [];
  (parsed.items || []).forEach((entry, index) => {
    const itemPath = `/items/${index}`;
    const nodeId = String(entry.node_id || '').trim();
    const targetNode = targetNodeMap.get(nodeId);
    if (!targetNode) {
      addIssue(`${itemPath}/node_id`, `未知或无需分类的 node_id「${nodeId}」，只能填写 ${UNCLASSIFIED_NODES_FILE} 中列出的待分类节点 ID`);
      return;
    }
    if (seenIds.has(nodeId)) {
      addIssue(`${itemPath}/node_id`, `node_id「${nodeId}」（${targetNode.number} ${targetNode.title}）重复出现`);
      return;
    }
    seenIds.add(nodeId);
    const mode = String(entry.content_mode || '');
    if (!CLASSIFICATION_CONTENT_MODES.includes(mode)) {
      addIssue(`${itemPath}/content_mode`, `「${targetNode.title}」的 content_mode「${mode}」无效`);
    } else if (outlineMode === 'standalone-technical' && !STANDALONE_TECHNICAL_ALLOWED_MODES.has(mode)) {
      addIssue(
        `${itemPath}/content_mode`,
        `技术文件独立成册模式下，「${targetNode.title}」不能分类为 ${mode}（允许值：${[...STANDALONE_TECHNICAL_ALLOWED_MODES].join('、')}）`,
      );
    }
    if (mode === 'rule-page') {
      if (!(RULE_BASES as readonly string[]).includes(String(entry.rule_basis || ''))) {
        addIssue(`${itemPath}/rule_basis`, `「${targetNode.title}」分类为 rule-page 时必须填写 rule_basis（technical | business | both）`);
      }
    } else if (entry.rule_basis !== undefined) {
      addIssue(`${itemPath}/rule_basis`, `「${targetNode.title}」分类为 ${mode} 时不得携带 rule_basis 字段`);
    }
    let normalizedSource: ClassificationOutputItem['source'] = null;
    if (entry.source !== null) {
      if (!structure?.units?.size) {
        addIssue(`${itemPath}/source`, `当前没有可用的招标原文结构，「${targetNode.title}」的 source 必须填 null`);
      } else {
        let unitKey = '';
        if (entry.source.source) {
          unitKey = normalizeSourcePath(entry.source.source);
          if (!structure.units.has(unitKey)) {
            addIssue(
              `${itemPath}/source/source`,
              `「${targetNode.title}」的 source.source「${entry.source.source}」不在可选来源中（可选值：${[...structure.units.keys()].join('、')}）`,
            );
          }
        } else if (structure.units.size === 1) {
          unitKey = structure.units.keys().next().value as string;
        } else {
          addIssue(`${itemPath}/source`, `原文来自多份文件，「${targetNode.title}」填写非空 source 时必须指定 source.source`);
        }
        if (unitKey && structure.units.has(unitKey)) {
          const unit = structure.units.get(unitKey)!;
          const { start, end } = entry.source;
          if (start >= end) {
            addIssue(`${itemPath}/source`, `「${targetNode.title}」的位置 [${start}, ${end}) 无效，start 必须小于 end`);
          } else if (start < unit.min || end > unit.end) {
            addIssue(`${itemPath}/source`, `「${targetNode.title}」的位置 [${start}, ${end}) 超出原文范围 [${unit.min}, ${unit.end})`);
          } else {
            normalizedSource = structure.multipleSources
              ? { start, end, source: unitKey }
              : { start, end };
          }
        }
      }
    }
    normalizedItems.push({
      node_id: nodeId,
      content_mode: mode,
      ...(mode === 'rule-page' ? { rule_basis: entry.rule_basis } : {}),
      source: normalizedSource,
    });
  });
  for (const [nodeId, targetNode] of targetNodeMap.entries()) {
    if (!seenIds.has(nodeId)) {
      addIssue('/items', `遗漏了待分类节点「${targetNode.number} ${targetNode.title}」（node_id: ${nodeId}）`);
    }
  }
  if (!issues.length) {
    const classifiedById = new Map(normalizedItems.map((item) => [item.node_id, item]));
    const mergedDirectoryLeaves: string[] = [];
    const mergedPricedBoqLeaves: string[] = [];
    for (const leaf of existingLeaves) {
      const id = String(leaf.id || '');
      const effectiveMode = classifiedById.get(id)?.content_mode || contentModeOf(leaf);
      const label = `${String(leaf.number || '')} ${String(leaf.title || '')}`.trim();
      if (effectiveMode === 'directory-generate') mergedDirectoryLeaves.push(label);
      if (effectiveMode === 'priced-boq') mergedPricedBoqLeaves.push(label);
    }
    if (mergedDirectoryLeaves.length > 1) {
      addIssue('/items', `全目录最多只能有 1 个 content_mode="directory-generate"（目录生成）叶子节点，当前合并后共 ${mergedDirectoryLeaves.length} 个：${mergedDirectoryLeaves.join('、')}`);
    }
    if (mergedPricedBoqLeaves.length > 1) {
      addIssue('/items', `全目录最多只能有 1 个 content_mode="priced-boq"（已标价工程量清单）叶子节点，当前合并后共 ${mergedPricedBoqLeaves.length} 个：${mergedPricedBoqLeaves.join('、')}`);
    }
  }
  return {
    value: issues.length ? null : { items: normalizedItems },
    issues,
  };
}

/** 供任务 runner 复用：从目录树中挑出待分类叶子并构造目标清单。 */
export function buildClassificationTargets(outline: Array<Record<string, unknown>>): {
  numberedTree: Array<Record<string, unknown> & { number: string }>;
  targetNodes: ClassificationTargetNode[];
  targetNodeMap: Map<string, ClassificationTargetNode>;
  existingLeaves: Array<Record<string, unknown>>;
  existingSpecialCounts: { directoryGenerate: number; pricedBoq: number };
} {
  const numberedTree = numberOutline(outline);
  const leaves = collectNumberedLeaves(numberedTree);
  const unclassified = leaves.filter(({ item }) => contentModeOf(item) === UNCLASSIFIED_CONTENT_MODE);
  const targetNodes: ClassificationTargetNode[] = unclassified.map(({ item, path }) => ({
    node_id: String(item.id || ''),
    number: String(item.number || ''),
    title: String(item.title || ''),
    description: String(item.description || '').trim(),
    parent_titles: path.slice(0, -1),
  }));
  const targetNodeMap = new Map(targetNodes.map((node) => [node.node_id, node]));
  const existingLeaves = leaves.map(({ item }) => item);
  const existingClassifiedLeaves = leaves
    .map(({ item }) => item)
    .filter((item) => !targetNodeMap.has(String(item.id || '')));
  return {
    numberedTree,
    targetNodes,
    targetNodeMap,
    existingLeaves,
    existingSpecialCounts: {
      directoryGenerate: existingClassifiedLeaves.filter((leaf) => contentModeOf(leaf) === 'directory-generate').length,
      pricedBoq: existingClassifiedLeaves.filter((leaf) => contentModeOf(leaf) === 'priced-boq').length,
    },
  };
}

/** Web 适配：agentService.runTask 的 validateOutput 需用抛错触发自动修复，而不是返回 issues 对象。 */
export function validateClassificationForAgent(
  content: unknown,
  input: Parameters<typeof validateClassificationOutput>[1],
): { items: ClassificationOutputItem[] } {
  const result = validateClassificationOutput(content, input);
  if (!result.value || result.issues.length) {
    throw new Error(result.issues.map((issue) => issue.message).join('\n') || '目录节点分类结果不符合要求');
  }
  return result.value;
}
