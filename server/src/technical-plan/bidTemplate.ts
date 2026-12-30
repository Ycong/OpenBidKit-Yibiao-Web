// 商务模板抽取与字段回填（Web 版，基于 OpenXmlHelper）。
//
// 桌面流程：Agent 通读招标 Word 块结构 → 给出每个商务章节的块区间 → extract-chapters 拼出
// template-source.docx（+ template-source.chapters.json）→ scan-template-fields 扫出候选字段
// → Agent 分类 → fill-template-fields 回填。
// Web 端：用 list-blocks 取块结构，本地按标题相似度定位章节区间（无需 LLM），再调
// extract-chapters / scan-template-fields / fill-template-fields；元数据以 JSON 文件落在工作区
// technical-plan/bid-template/ 下，导出时直接读取。
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import {
  createWorkspacePaths,
  getAssetFilePath,
  getCredentialImageFile,
  getPersonnelCertFile,
} from '../document/paths';
import { createAssetLibraryStore } from '../asset-library/store';
import { createPersonnelStore } from '../personnel/store';
import { CREDENTIAL_IMAGE_FIELD_LABELS, loadCredentialSnapshot } from '../credential-library/store';
import { buildCredentialFacts, formatCredentialFactsForPrompt, hasCredentialFacts } from '../credential-library/facts';
import { createTechnicalPlanStore } from './store';
import {
  collectOutlineLeaves,
  TEMPLATE_EXTRACTABLE_CONTENT_MODES,
} from './outlineModes';
import {
  getOpenXmlHelperService,
  OPENXML_ENVIRONMENT_ERROR_CODE,
  type ListBlocksSource,
  type OpenXmlHelperService,
  type TemplateLayoutFile,
} from '../openxml/service';
import {
  buildLocalClassification,
  classifyBidTemplate,
  repairBidTemplateClassification,
  expandTemplateClassification,
  hasClassificationContent,
  type BidTemplateCandidate,
  type BidTemplateChapterMeta,
  type BidTemplateClassification,
  type BidTemplateFieldGroup,
  type BidTemplatePosition,
  type BidTemplateRemoval,
  type BidTemplateRepeat,
  type BidTemplateHeading,
  type BidTemplateTableExpansion,
  type TemplateFieldSelection,
} from './bidTemplateClassification';
import type { BidTemplatePromptContext } from './bidTemplatePrompt';
import {
  collectRuleTableSpecs,
  generateRuleTablesWithRepair,
} from './bidTemplateRuleTables';
import {
  buildTemplateLayoutCheckReport,
  checkRuleTableFills,
  checkTemplateLayout,
  formatTemplateLayoutIssues,
  type TemplateLayoutCheckReport,
  type TemplateLayoutIssue,
} from './templateLayoutCheck';
import { isBidTemplateAutoFillMode } from './bidTemplateGuides';
import {
  BID_TEMPLATE_ATTACHMENT_MAX_FILES,
  BID_TEMPLATE_ATTACHMENT_EXTS,
  formatBidTemplateValidationErrors,
  normalizeBidTemplateFieldValues,
  reconcileEvidenceBindings,
  validateBidTemplateAttachmentImage,
  type BidTemplateEvidenceBinding,
} from './bidTemplateValidation';

export type { BidTemplateEvidenceBinding } from './bidTemplateValidation';
export {
  BID_TEMPLATE_ATTACHMENT_MAX_BYTES,
  BID_TEMPLATE_ATTACHMENT_MAX_DIMENSION,
  BID_TEMPLATE_ATTACHMENT_MAX_FILES,
  validateBidTemplateAttachmentImage,
  readImageDimensions,
} from './bidTemplateValidation';

export {
  buildTemplateFieldSelections,
  deriveTemplateFieldName,
  cleanFieldName,
} from './bidTemplateClassification';
export type {
  BidTemplateCandidate,
  BidTemplateChapterMeta,
  BidTemplateClassification,
  BidTemplateFieldGroup,
  BidTemplatePosition,
  BidTemplateRemoval,
  BidTemplateRepeat,
  BidTemplateHeading,
  BidTemplateTableExpansion,
  TemplateFieldSelection,
} from './bidTemplateClassification';

export const BID_TEMPLATE_DIR_NAME = 'bid-template';
export const BID_TEMPLATE_SOURCE_NAME = 'template-source.docx';
export const BID_TEMPLATE_CHAPTERS_NAME = 'template-source.chapters.json';
export const BID_TEMPLATE_FINAL_NAME = 'template-final.docx';
export const BID_TEMPLATE_CANDIDATES_NAME = 'candidates.json';
export const BID_TEMPLATE_FIELDS_NAME = 'fields.json';
export const BID_TEMPLATE_VALUES_NAME = 'field-values.json';
export const BID_TEMPLATE_FILLED_NAME = 'template-filled.docx';
export const BID_TEMPLATE_META_NAME = 'meta.json';
/** scan-template-fields 产出的带定位号模版正文（供 AI 分类与排查）。 */
export const BID_TEMPLATE_TEXT_NAME = 'template-text.txt';
/** apply-template-fields 产出的效果正文（供排查/预览）。 */
export const BID_TEMPLATE_PREVIEW_NAME = 'template-preview.txt';
/** 槽位分类结果（AI 或本地兜底）落盘，便于复现与排查。 */
export const BID_TEMPLATE_CLASSIFICATION_NAME = 'classification.json';
export const BID_TEMPLATE_RULE_TABLES_NAME = 'rule-tables.json';
/** 最近一次版式校验报告（抽取/保存/规则表生成/导出前/手动校验都会更新）。 */
export const BID_TEMPLATE_LAYOUT_CHECK_NAME = 'layout-check.json';
export const BID_TEMPLATE_ATTACHMENTS_DIR_NAME = 'attachments';
/** 字段与资信库图片的绑定关系（证据溯源；与此前人工上传的附件互不影响）。 */
export const BID_TEMPLATE_EVIDENCE_NAME = 'evidence.json';
const ATTACHMENT_IMAGE_EXTS = BID_TEMPLATE_ATTACHMENT_EXTS;
const ATTACHMENT_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

/** 已上传到工作区的商务模板附件图片。 */
export interface BidTemplateAttachment {
  /** 原始文件名（上传）或存储文件名（列表）。 */
  name: string;
  /** 工作区相对路径，直接用于 fill-template-fields 的 image。 */
  path: string;
  size: number;
}

/** 资信库（公司资质库 / 人员资质库）中可供商务模板附件选择的图片。 */
export interface BidTemplateAssetImage {
  id: string;
  library: string;
  libraryLabel: string;
  group: string;
  label: string;
  name: string;
  itemId: string;
  certId?: string;
  fileId: string;
  /** 客户端带鉴权拉取缩略图的接口路径。 */
  fileUrl: string;
}

/** 当前项目可用的招标原件（供界面展示原件份数与抽取状态）。 */
export interface BidTemplateTenderSource {
  id: string;
  fileName: string;
  sourceDocxPath?: string;
  sourceDocxError?: string;
  pdfHasTextLayer?: boolean;
}

/** 规则表回填：清单表给出 field_ids，表格位置给出 slot；规则/数值形状遵循 RuleTableWriter 契约。 */
export interface BidTemplateRuleTableFill {
  field_ids?: string[];
  slot?: string;
  /** 清单表以给定 columns/rows 整表替换（Rebuild）；表格位置与照原表填写不写。 */
  rebuild?: boolean;
  columns?: string[];
  rows: Array<{
    from?: number;
    like?: number;
    group?: string;
    values?: string[];
    cells?: Array<{ column: number; value: string }>;
  }>;
}

function isAttachmentImage(filename: string): boolean {
  return ATTACHMENT_IMAGE_EXTS.has(path.extname(filename).toLowerCase());
}

/** 相对 workspace 的商务模板目录。 */
export function bidTemplateRelativeDir(): string {
  return `technical-plan/${BID_TEMPLATE_DIR_NAME}`;
}
export function bidTemplateRelativePath(name: string): string {
  return `${bidTemplateRelativeDir()}/${name}`;
}

export interface BidTemplateOutlineLeaf {
  id: string;
  title: string;
  description?: string;
  contentMode?: string;
  ruleBasis?: string;
  /** v2 格式抽取得到的原文位置：Word 原件相对路径（可选）与块号区间 [start, end)。 */
  source?: { source?: string; start: number; end: number };
}

// extract-chapters 请求字段：StartBlock/EndBlock/Source/SourceTitle 走默认 camelCase，
// auto_fill/rule_page 由 C# 显式 [JsonPropertyName] 指定为蛇形。
export interface LocatedBidTemplateChapter {
  id: string;
  title: string;
  source: string;
  startBlock: number;
  endBlock: number;
  auto_fill: boolean;
  rule_page?: boolean;
  /** 仅用于 Web 侧合并元数据，不发送给 C# extract-chapters。 */
  content_mode?: string;
  rule_basis?: string;
  /** 多原件场景下命中该章节的全部来源（首个为自动选用来源），供界面人工选源。 */
  source_candidates?: string[];
}

export interface BidTemplateMeta {
  version: 1;
  extractedAt: string;
  sourceDocxPaths: string[];
  chapters: BidTemplateChapterMeta[];
  warnings: string[];
  /** 最终可填字段数（apply-template-fields 产出的字段定义数）。 */
  fieldCount?: number;
  /** 扫描到的候选字段数。 */
  candidateCount?: number;
  /** 槽位分类来源：ai = AI 语义分类，local = 本地确定性分类，none = 无可分类内容。 */
  classificationSource?: 'ai' | 'local' | 'none';
  /** AI 语义分类成功分组数。 */
  aiGroupCount?: number;
  /** AI 分类被 C# 拒绝后的多轮修复轮数（最多 2 轮，0 表示未触发）。 */
  aiRepairRounds?: number;
  /** 补充槽位/清理/重复条目/动态扩行数量（AI 分类产出）。 */
  positionCount?: number;
  removalCount?: number;
  repeatCount?: number;
  tableExpansionCount?: number;
  /** 最近一次版式校验摘要；完整问题见 layout-check.json。 */
  layoutCheck?: { ok: boolean; errors: number; warnings: number; checkedAt: string };
}

/** apply-template-fields 产出的最终字段定义（fields.json）。 */
export interface BidTemplateFieldDefinition {
  id: string;
  name: string;
  subject?: string;
  section?: string;
  fill_by?: string;
  signature?: boolean;
  instruction?: string;
  kind?: string;
  options?: string[];
  table_id?: string;
  row?: number;
  entry?: boolean;
  context?: string;
}

export interface BidTemplateFieldDefinitions {
  version?: number;
  chapters?: BidTemplateChapterMeta[];
  fields?: BidTemplateFieldDefinition[];
}

/** 回填一个字段的值（与 C# TemplateFieldFillValue 对应）：文字 / 勾选项 / 择一 / 附件图片 / 留空 五选一。 */
export interface BidTemplateFieldFillValue {
  id: string;
  value?: string;
  selected?: string[];
  option?: string;
  image?: string;
  blank?: boolean;
}

const TITLE_PREFIX_PATTERNS: RegExp[] = [
  /^第[一二三四五六七八九十百千零0-9]+[章节篇部分卷]\s*/,
  /^[（(][一二三四五六七八九十0-9]+[)）]\s*/,
  /^[一二三四五六七八九十]+[、.．]\s*/,
  /^[0-9]+(\.[0-9]+)*[、.．)）]?\s*/,
  /^[①-⑳]\s*/,
];

function normalizeTitleText(value: unknown): string {
  let text = String(value || '').trim();
  text = text.replace(/^#+\s*/, '');
  for (const pattern of TITLE_PREFIX_PATTERNS) {
    const next = text.replace(pattern, '').trim();
    if (next) text = next;
  }
  return text.replace(/[\s\u3000]/g, '').replace(/[：:；;，,。.、（）()【】\[\]「」“”"'`~!！?？\-—_/\\]/g, '').toLowerCase();
}

function bigrams(text: string): Set<string> {
  const set = new Set<string>();
  for (let index = 0; index < text.length - 1; index += 1) {
    set.add(text.slice(index, index + 2));
  }
  return set;
}

function titleScore(title: string, blockText: string): number {
  const a = normalizeTitleText(title);
  const b = normalizeTitleText(blockText);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (b.startsWith(a) || a.startsWith(b)) {
    return 78 + Math.round((Math.min(a.length, b.length) / Math.max(a.length, b.length)) * 15);
  }
  if (b.includes(a)) return 70;
  if (a.includes(b) && b.length >= 4) return 66;
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (!ga.size || !gb.size) return 0;
  let common = 0;
  for (const gram of ga) if (gb.has(gram)) common += 1;
  const ratio = common / Math.min(ga.size, gb.size);
  if (ratio >= 0.85 && a.length >= 4) return 62;
  if (ratio >= 0.65 && a.length >= 5) return 50;
  return 0;
}

const MIN_TITLE_SCORE = 46;

interface BlockCandidate {
  sourceIndex: number;
  /** 块在 source.blocks 数组中的位置（与 C# BlockIndex 一致）。 */
  blockIndex: number;
  score: number;
  /** source 区间显式给出的结束位置（blocks 数组下标）；未提供时按标题层级推算。 */
  explicitEndBlock?: number;
}

function normalizedTemplatePath(value: unknown): string {
  return String(value || '').trim().replace(/\\/g, '/');
}

function blockPositionForIndex(blocks: ListBlocksSource['blocks'], target: number): number {
  let fallback = -1;
  for (let position = 0; position < blocks.length; position += 1) {
    const index = Number(blocks[position]?.index);
    if (index === target) return position;
    if (index >= target && fallback < 0) fallback = position;
  }
  return fallback;
}

/** 按 v2 目录的 source 精确块区间定位章节；无法可靠解析时返回 null，由调用方回退标题匹配。 */
function locateBySourceRange(leaf: BidTemplateOutlineLeaf, sources: ListBlocksSource[]): {
  hit: BlockCandidate;
  sourceCandidates: string[];
  warning?: string;
} | null {
  const anchor = leaf.source;
  if (!anchor || !Number.isFinite(Number(anchor.start)) || !Number.isFinite(Number(anchor.end))) return null;
  const requestedSource = normalizedTemplatePath(anchor.source);
  const sourceIndex = requestedSource
    ? sources.findIndex((item) => normalizedTemplatePath(item.path) === requestedSource)
    : sources.length === 1 ? 0 : -1;
  if (sourceIndex < 0) {
    return {
      hit: { sourceIndex: 0, blockIndex: -1, score: 0 },
      sourceCandidates: [],
      warning: requestedSource
        ? `章节《${leaf.title}》的 source 原件《${requestedSource}》不在招标原件列表中，已回退标题定位`
        : `章节《${leaf.title}》的 source 未指定原件且存在多份原件，已回退标题定位`,
    };
  }
  const source = sources[sourceIndex];
  const blocks = source?.blocks || [];
  const start = Number(anchor.start);
  const end = Number(anchor.end);
  const startPosition = blockPositionForIndex(blocks, start);
  if (startPosition < 0 || end <= start) {
    return {
      hit: { sourceIndex, blockIndex: -1, score: 0 },
      sourceCandidates: [source.path],
      warning: `章节《${leaf.title}》的 source 区间 [${start}, ${end}) 无效，已回退标题定位`,
    };
  }
  let endPosition = blocks.length;
  for (let position = startPosition; position < blocks.length; position += 1) {
    if (Number(blocks[position]?.index) >= end) {
      endPosition = position;
      break;
    }
  }
  if (endPosition <= startPosition) endPosition = Math.min(blocks.length, startPosition + 1);
  return {
    hit: { sourceIndex, blockIndex: startPosition, score: 100, explicitEndBlock: endPosition },
    sourceCandidates: [source.path],
  };
}

function findBestBlocks(leaf: BidTemplateOutlineLeaf, sources: ListBlocksSource[]): BlockCandidate[] {
  const candidates: BlockCandidate[] = [];
  for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
    const blocks = sources[sourceIndex]?.blocks || [];
    let sourceBest: BlockCandidate | null = null;
    for (let position = 0; position < blocks.length; position += 1) {
      const block = blocks[position];
      if (block.empty || block.kind !== 'paragraph') continue;
      const text = String(block.text || '').trim();
      if (!text) continue;
      let score = titleScore(leaf.title, text);
      if (!score && leaf.description) score = Math.min(titleScore(leaf.description, text), 40);
      if (score < MIN_TITLE_SCORE) continue;
      if (block.heading) score += 8;
      if (score > (sourceBest?.score || 0)) sourceBest = { sourceIndex, blockIndex: position, score };
    }
    if (sourceBest) candidates.push(sourceBest);
  }
  // 分数相同时按原件上传顺序取较早的一份，保证多原件定位结果确定。
  return candidates.sort((a, b) => b.score - a.score || a.sourceIndex - b.sourceIndex);
}

function isHeadingBefore(blocks: ListBlocksSource['blocks'], index: number, startLevel: number): boolean {
  const block = blocks[index];
  if (!block) return false;
  if (block.kind !== 'paragraph') return false;
  if (!block.heading) return false;
  const level = Number(block.outline_level || 0) || 1;
  return level <= startLevel;
}

/**
 * 按标题在招标原件块结构中定位各商务章节的块区间（纯函数，便于测试）。
 *  - 每个叶子取标题最匹配的段落块作为起点；
 *  - 终点为下一个同级/更高级标题块，或下一个已定位章节的起点，或文档末尾；
 *  - 同一章起点的重复命中会被跳过并记入 warnings。
 */
export function locateChaptersInBlocks(
  leaves: BidTemplateOutlineLeaf[],
  sources: ListBlocksSource[],
  options: { sourceSelections?: Record<string, string> } = {},
): { chapters: LocatedBidTemplateChapter[]; warnings: string[] } {
  const warnings: string[] = [];
  const sourceSelections = options.sourceSelections || {};
  const hits: Array<{ leaf: BidTemplateOutlineLeaf; hit: BlockCandidate; sourceCandidates: string[] }> = [];
  const usedStarts = new Map<string, string>();
  for (const leaf of leaves) {
    const selectedSource = String(sourceSelections[leaf.id] || '').trim().replace(/\\/g, '/');
    // 人工选源优先级最高；否则优先使用 v2 已确认目录的 source 精确区间，再回退标题匹配。
    if (!selectedSource) {
      const direct = locateBySourceRange(leaf, sources);
      if (direct?.warning) warnings.push(direct.warning);
      if (direct && direct.hit.blockIndex >= 0) {
        const sourcePath = sources[direct.hit.sourceIndex].path;
        const key = `${sourcePath}#${direct.hit.blockIndex}`;
        if (usedStarts.has(key)) {
          warnings.push(`章节《${leaf.title}》与《${usedStarts.get(key)}》命中同一原文位置，已跳过`);
          continue;
        }
        usedStarts.set(key, leaf.title);
        hits.push({ leaf, hit: direct.hit, sourceCandidates: direct.sourceCandidates });
        continue;
      }
    }
    const matches = findBestBlocks(leaf, sources);
    const hit = (selectedSource
      ? matches.find((item) => String(sources[item.sourceIndex]?.path || '').trim().replace(/\\/g, '/') === selectedSource)
      : matches[0]) || null;
    if (!hit) {
      warnings.push(selectedSource
        ? `所选原件中未定位到章节《${leaf.title}》（${selectedSource}）`
        : `未在招标原件中定位到章节《${leaf.title}》`);
      continue;
    }
    const alternatives = matches.filter((item) => item !== hit);
    if (alternatives.length) {
      const chosen = sources[hit.sourceIndex].path;
      const others = alternatives.map((item) => sources[item.sourceIndex].path);
      warnings.push(`章节《${leaf.title}》在多份招标原件中均命中，已选用《${path.basename(chosen)}》（其余：${others.map((item) => path.basename(item)).join('、')}）`);
    }
    const sourcePath = sources[hit.sourceIndex].path;
    const key = `${sourcePath}#${hit.blockIndex}`;
    if (usedStarts.has(key)) {
      warnings.push(`章节《${leaf.title}》与《${usedStarts.get(key)}》命中同一原文位置，已跳过`);
      continue;
    }
    usedStarts.set(key, leaf.title);
    hits.push({ leaf, hit, sourceCandidates: matches.map((item) => sources[item.sourceIndex].path) });
  }
  const allStarts = new Map<string, Set<number>>();
  for (const { hit } of hits) {
    const sourcePath = sources[hit.sourceIndex].path;
    if (!allStarts.has(sourcePath)) allStarts.set(sourcePath, new Set());
    allStarts.get(sourcePath)!.add(hit.blockIndex);
  }
  const chapters: LocatedBidTemplateChapter[] = [];
  for (const { leaf, hit, sourceCandidates } of hits) {
    const source = sources[hit.sourceIndex];
    const blocks = source.blocks;
    const startBlock = blocks[hit.blockIndex];
    if (!startBlock) continue;
    const startLevel = startBlock.heading ? (Number(startBlock.outline_level || 0) || 1) : 0;
    const starts = allStarts.get(source.path) || new Set<number>();
    let endBlock = hit.explicitEndBlock ?? blocks.length;
    if (hit.explicitEndBlock === undefined) {
      for (let index = hit.blockIndex + 1; index < blocks.length; index += 1) {
        if (starts.has(index) && index !== hit.blockIndex) {
          endBlock = index;
          break;
        }
        if (startLevel > 0 && isHeadingBefore(blocks, index, startLevel)) {
          endBlock = index;
          break;
        }
      }
    }
    if (endBlock <= hit.blockIndex) endBlock = Math.min(blocks.length, hit.blockIndex + 1);
    const contentMode = String(leaf.contentMode || '');
    chapters.push({
      id: leaf.id,
      title: leaf.title,
      source: source.path,
      startBlock: hit.blockIndex,
      endBlock,
      // 对齐桌面 isAutoFillTemplateMode：通用模板、投标函、政策声明、产品配置、节能清单、规则页码均自动填写；
      // 人工填写与报价/开标类由商务表格/人工流程处理。
      auto_fill: isBidTemplateAutoFillMode(contentMode),
      ...(contentMode === 'rule-page' ? { rule_page: true } : {}),
      ...(contentMode ? { content_mode: contentMode } : {}),
      ...(leaf.ruleBasis ? { rule_basis: leaf.ruleBasis } : {}),
      ...(sourceCandidates.length > 1 ? { source_candidates: sourceCandidates } : {}),
    });
  }
  return { chapters, warnings };
}

/** 从大纲中挑出需要进入商务模板的叶子（可抽取类且非目录生成）。 */
export function collectTemplateOutlineLeaves(outline: unknown): BidTemplateOutlineLeaf[] {
  const leaves = collectOutlineLeaves((Array.isArray(outline) ? outline : []) as Array<Record<string, unknown>>);
  return leaves
    .map(({ item }) => item as Record<string, unknown>)
    .filter((item) => {
      const mode = String(item.contentMode ?? item.content_mode ?? '');
      return TEMPLATE_EXTRACTABLE_CONTENT_MODES.has(mode) && mode !== 'directory-generate';
    })
    .map((item) => ({
      id: String(item.id || ''),
      title: String(item.title || ''),
      description: String(item.description || ''),
      contentMode: String(item.contentMode ?? item.content_mode ?? ''),
      ruleBasis: String(item.ruleBasis ?? item.rule_basis ?? ''),
    }))
    .filter((leaf) => leaf.id && leaf.title);
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    return JSON.parse(fsSync.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function assertHelperAvailable(service: OpenXmlHelperService): void {
  if (!service.isAvailable()) {
    const error = new Error(`Open XML 助手尚未安装：${service.executablePath}`) as Error & { code?: string };
    error.code = OPENXML_ENVIRONMENT_ERROR_CODE;
    throw error;
  }
}

/** 把持久化/客户端的字段值条目规范化为 fill-template-fields 的 values 项。 */
function toFillValue(item: Record<string, unknown>): BidTemplateFieldFillValue {
  const value: BidTemplateFieldFillValue = { id: String(item.id || '').trim() };
  if (Array.isArray(item.selected)) value.selected = item.selected.map((entry) => String(entry ?? '').trim()).filter(Boolean);
  else if (item.option !== undefined && item.option !== null) value.option = String(item.option).trim();
  else if (item.image !== undefined && item.image !== null) value.image = String(item.image).trim();
  else if (item.blank === true) value.blank = true;
  else value.value = String(item.value ?? '').trim();
  return value;
}

function ruleTableKey(table: BidTemplateRuleTableFill): string {
  if (table.slot) return `slot:${table.slot}`;
  return `list:${[...(table.field_ids || [])].sort().join(',')}`;
}

/**
 * 合并规则表：AI 编制的 like 新增行、slot 表格和未涉及的原表行保留；
 * 客户端手工提交的清单表按 from 行覆盖对应原表行（用于在 AI 结果上微调）。
 */
export function mergeRuleTableFills(persisted: BidTemplateRuleTableFill[], incoming: BidTemplateRuleTableFill[]): BidTemplateRuleTableFill[] {
  const merged: BidTemplateRuleTableFill[] = (Array.isArray(persisted) ? persisted : [])
    .filter((table) => table && typeof table === 'object')
    .map((table) => ({ ...table, rows: [...(table.rows || [])] }));
  for (const table of incoming || []) {
    if (!table || typeof table !== 'object' || !Array.isArray(table.rows)) continue;
    const key = ruleTableKey(table);
    const index = merged.findIndex((item) => ruleTableKey(item) === key);
    if (key.startsWith('slot:')) {
      if (index >= 0) merged[index] = table;
      else merged.push(table);
      continue;
    }
    if (index < 0) {
      merged.push(table);
      continue;
    }
    const base = merged[index];
    const rows = [...(base.rows || [])];
    for (const row of table.rows) {
      if (typeof row.from === 'number') {
        const existing = rows.findIndex((item) => item.from === row.from);
        if (existing >= 0) rows[existing] = row;
        else {
          // 新出现的 from 行按所照行号插入，保持既有 like 行的相对位置不变。
          const insertAt = rows.findIndex((item) => (item.from ?? item.like ?? 0) > row.from!);
          if (insertAt >= 0) rows.splice(insertAt, 0, row);
          else rows.push(row);
        }
      } else if (typeof row.like === 'number' || row.group !== undefined || Array.isArray(row.values)) {
        rows.push(row);
      }
    }
    merged[index] = { ...base, rows };
  }
  return merged;
}

/** 同步判断项目是否已抽取商务模板（供导出路由快速选择导出链路）。 */
export function hasBidTemplateFiles(projectId: number): boolean {
  try {
    const paths = createWorkspacePaths(projectId);
    const dir = path.join(paths.technicalPlanDir, BID_TEMPLATE_DIR_NAME);
    return fsSync.existsSync(path.join(dir, BID_TEMPLATE_META_NAME)) && fsSync.existsSync(path.join(dir, BID_TEMPLATE_SOURCE_NAME));
  } catch {
    return false;
  }
}

export interface BidTemplateServiceDeps {
  prisma: PrismaClient;
  openXml?: OpenXmlHelperService;
}

export interface ExtractBidTemplateOptions {
  /** 调用 AI 的 JSON 接口（Web 端由路由用项目所有者配置包装）；缺省时只用本地确定性分类。 */
  requestJson?: (request: Record<string, unknown>) => Promise<unknown>;
  /** 任务化执行时的阶段进度回调（message + 0-100 进度）。 */
  onProgress?: (message: string, progress: number) => void;
  /** 任务化执行时的取消检查；返回 true 时抛出 TASK_CANCELLED 错误。 */
  shouldCancel?: () => boolean;
  /** 人工选源：章节节点 id → 指定的招标原件路径（须为 sources 中的原件）。不传时沿用自动定位。 */
  sourceSelections?: Record<string, string>;
  /** v2 等流程传入当前目录，避免再从 plan.outlineData 读取旧目录。 */
  outlineOverride?: unknown[];
  /** v2 等流程传入已按桌面口径筛选好的模板章节；传入后不再按 Web 的 TEMPLATE_EXTRACTABLE 重新筛选。 */
  templateItems?: BidTemplateOutlineLeaf[];
}

export interface GenerateRuleTablesOptions {
  requestJson?: (request: Record<string, unknown>) => Promise<unknown>;
  onProgress?: (message: string, progress: number) => void;
  shouldCancel?: () => boolean;
}

function taskCancelledError(): Error {
  const error = new Error('任务已取消') as Error & { code?: string };
  error.code = 'TASK_CANCELLED';
  return error;
}

export interface ExtractBidTemplateResult {
  ok: true;
  meta: BidTemplateMeta;
  /** 最终可填字段数（apply-template-fields 产出）。 */
  fieldCount: number;
  /** 扫描候选字段数。 */
  candidateCount: number;
  /** 槽位分类来源：ai = AI 语义分类，local = 本地确定性分类，none = 无可分类内容。 */
  classificationSource: 'ai' | 'local' | 'none';
  candidates: unknown[];
}

/** 从技术方案状态提取 AI 分类所需的项目背景（概述、响应文件要求、全局事实、目录）。 */
function buildPromptContext(
  plan: unknown,
  outline: unknown[],
  credentialFacts?: string,
  outlineLeaves?: BidTemplateOutlineLeaf[],
): BidTemplatePromptContext {
  const state = (plan || {}) as Record<string, unknown>;
  const tasks = (state.bidAnalysisTasks || {}) as Record<string, unknown>;
  const responseRequirements = tasks.responseFileRequirements as unknown;
  const responseText = typeof responseRequirements === 'string'
    ? responseRequirements
    : String((responseRequirements as { content?: unknown } | null | undefined)?.content || '');
  let globalFactsText = '';
  if (Array.isArray(state.globalFacts)) {
    globalFactsText = (state.globalFacts as unknown[])
      .map((group) => {
        if (!group || typeof group !== 'object') return '';
        const record = group as Record<string, unknown>;
        const title = String(record.title || record.id || '');
        const content = typeof record.content === 'string' ? record.content : JSON.stringify(record.content || '');
        return title ? `${title}：${content}` : content;
      })
      .filter(Boolean)
      .join('\n');
  }
  return {
    projectOverview: String(state.projectOverview || ''),
    responseFileRequirements: responseText,
    globalFacts: globalFactsText,
    ...(credentialFacts ? { credentialFacts } : {}),
    outline: (outlineLeaves || collectTemplateOutlineLeaves(outline)).map((leaf) => ({
      id: leaf.id,
      title: leaf.title,
      contentMode: leaf.contentMode,
    })),
  };
}

export function createBidTemplateService(deps: BidTemplateServiceDeps) {
  const service = deps.openXml || getOpenXmlHelperService();
  const store = createTechnicalPlanStore(deps.prisma);

  function pathsFor(projectId: number) {
    const paths = createWorkspacePaths(projectId);
    const dir = path.join(paths.technicalPlanDir, BID_TEMPLATE_DIR_NAME);
    return {
      workspaceDir: paths.workspaceDir,
      dir,
      sourceAbs: path.join(dir, BID_TEMPLATE_SOURCE_NAME),
      chaptersAbs: path.join(dir, BID_TEMPLATE_CHAPTERS_NAME),
      finalAbs: path.join(dir, BID_TEMPLATE_FINAL_NAME),
      candidatesAbs: path.join(dir, BID_TEMPLATE_CANDIDATES_NAME),
      fieldsAbs: path.join(dir, BID_TEMPLATE_FIELDS_NAME),
      valuesAbs: path.join(dir, BID_TEMPLATE_VALUES_NAME),
      filledAbs: path.join(dir, BID_TEMPLATE_FILLED_NAME),
      metaAbs: path.join(dir, BID_TEMPLATE_META_NAME),
      textAbs: path.join(dir, BID_TEMPLATE_TEXT_NAME),
      previewAbs: path.join(dir, BID_TEMPLATE_PREVIEW_NAME),
      classificationAbs: path.join(dir, BID_TEMPLATE_CLASSIFICATION_NAME),
      attachmentsDir: path.join(dir, BID_TEMPLATE_ATTACHMENTS_DIR_NAME),
      attachmentsRelativeDir: bidTemplateRelativePath(BID_TEMPLATE_ATTACHMENTS_DIR_NAME),
      ruleTablesAbs: path.join(dir, BID_TEMPLATE_RULE_TABLES_NAME),
      layoutCheckAbs: path.join(dir, BID_TEMPLATE_LAYOUT_CHECK_NAME),
      evidenceAbs: path.join(dir, BID_TEMPLATE_EVIDENCE_NAME),
    };
  }

  /** 资信库事实文本（供分类/规则表提示词引用真实企业、人员、资质、业绩；读取失败时静默留空）。 */
  async function readCredentialFactText(): Promise<string> {
    try {
      const snapshot = await loadCredentialSnapshot(deps.prisma);
      const facts = buildCredentialFacts(snapshot);
      return hasCredentialFacts(facts) ? formatCredentialFactsForPrompt(facts) : '';
    } catch {
      return '';
    }
  }

  function readEvidenceBindings(files: ReturnType<typeof pathsFor>): BidTemplateEvidenceBinding[] {
    const stored = readJsonFile<{ bindings?: BidTemplateEvidenceBinding[] } | BidTemplateEvidenceBinding[] | null>(files.evidenceAbs, null);
    const list = Array.isArray(stored) ? stored : Array.isArray(stored?.bindings) ? stored!.bindings! : [];
    return list.filter((binding) => binding && typeof binding === 'object' && binding.fieldId && binding.path);
  }

  async function writeEvidenceBindings(files: ReturnType<typeof pathsFor>, bindings: BidTemplateEvidenceBinding[]): Promise<void> {
    await fs.writeFile(files.evidenceAbs, JSON.stringify({
      bindings,
      savedAt: new Date().toISOString(),
    }, null, 2), 'utf8');
  }

  /** 抽取商务模板：定位章节 → extract-chapters → scan-template-fields → AI/本地槽位分类 → apply-template-fields。 */
  async function extractBidTemplate(projectId: number, options: ExtractBidTemplateOptions = {}): Promise<ExtractBidTemplateResult> {
    assertHelperAvailable(service);
    const reportProgress = (message: string, progress: number) => options.onProgress?.(message, progress);
    const checkCancelled = () => {
      if (options.shouldCancel?.()) throw taskCancelledError();
    };
    reportProgress('开始抽取商务模板', 5);
    checkCancelled();
    const plan = await store.loadTechnicalPlan(projectId);
    const outline = Array.isArray(options.outlineOverride)
      ? options.outlineOverride
      : (plan.outlineData as { outline?: unknown[] } | null)?.outline || [];
    const leaves = Array.isArray(options.templateItems) && options.templateItems.length
      ? options.templateItems
      : collectTemplateOutlineLeaves(outline);
    if (!leaves.length) {
      throw new Error('当前大纲中没有可抽取到商务模板的章节（请先按完整投标文件或商务标独立成册模式生成目录）。');
    }
    const docxPaths = await store.listTenderSourceDocxRelativePaths(projectId);
    if (!docxPaths.length) {
      throw new Error('未找到招标原件 Word：请上传 Word 原件或文字版 PDF（导入时会自动预转 Word）；扫描件 PDF 无法提取商务模板。');
    }
    reportProgress('已确认目录章节与招标原件', 12);
    checkCancelled();
    const files = pathsFor(projectId);
    const workspaceDir = files.workspaceDir;
    await fs.mkdir(files.dir, { recursive: true });

    const blocks = await service.listBlocks(workspaceDir, docxPaths);
    const located = locateChaptersInBlocks(leaves, blocks.sources, {
      sourceSelections: options.sourceSelections,
    });
    if (!located.chapters.length) {
      throw new Error(`未能在大纲与招标原件之间定位商务章节：${located.warnings.slice(0, 3).join('；') || '无匹配章节'}`);
    }
    reportProgress(`已定位 ${located.chapters.length} 个商务章节`, 20);
    checkCancelled();
    const outputRel = bidTemplateRelativePath(BID_TEMPLATE_SOURCE_NAME);
    // 只把 C# extract-chapters 认识的字段放进去；content_mode/rule_basis 留在 Web 侧合并进章节元数据。
    const requestChapters = located.chapters.map((chapter) => ({
      id: chapter.id,
      title: chapter.title,
      source: chapter.source,
      startBlock: chapter.startBlock,
      endBlock: chapter.endBlock,
      auto_fill: chapter.auto_fill,
      ...(chapter.rule_page ? { rule_page: true } : {}),
    }));
    reportProgress('正在从招标原件中提取章节', 28);
    checkCancelled();
    await service.runJob(workspaceDir, {
      action: 'extract-chapters',
      request: { sources: docxPaths, chapters: requestChapters, output: outputRel },
      timeoutMs: 10 * 60 * 1000,
    });
    const chapterFile = await fs.readFile(files.chaptersAbs, 'utf8').catch(() => '');
    const parsedChapters = chapterFile ? JSON.parse(chapterFile) as { chapters?: BidTemplateChapterMeta[] } : {};
    const leafById = new Map(leaves.map((leaf) => [leaf.id, leaf]));
    const locatedById = new Map(located.chapters.map((chapter) => [chapter.id, chapter]));
    const chapters: BidTemplateChapterMeta[] = Array.isArray(parsedChapters.chapters) && parsedChapters.chapters.length
      ? parsedChapters.chapters.map((chapter) => {
        const id = String(chapter.id || '');
        const leaf = leafById.get(id);
        const locatedChapter = locatedById.get(id);
        const contentMode = String(leaf?.contentMode || locatedChapter?.content_mode || '');
        const ruleBasis = String(leaf?.ruleBasis || locatedChapter?.rule_basis || '');
        const source = String(locatedChapter?.source || chapter.source || '');
        return {
          id,
          title: String(chapter.title || ''),
          auto_fill: chapter.auto_fill !== false,
          ...(chapter.rule_page ? { rule_page: true } : {}),
          ...(contentMode ? { content_mode: contentMode } : {}),
          ...(ruleBasis ? { rule_basis: ruleBasis } : {}),
          ...(source ? { source } : {}),
          ...(chapter.orientation === 'landscape' || chapter.orientation === 'portrait' ? { orientation: chapter.orientation } : {}),
          ...(locatedChapter?.source_candidates?.length ? { source_candidates: locatedChapter.source_candidates } : {}),
          start_block: Number(chapter.start_block || 0),
          end_block: Number(chapter.end_block || 0),
        };
      })
      : located.chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        auto_fill: chapter.auto_fill,
        ...(chapter.rule_page ? { rule_page: true } : {}),
        ...(chapter.content_mode ? { content_mode: chapter.content_mode } : {}),
        ...(chapter.rule_basis ? { rule_basis: chapter.rule_basis } : {}),
        ...(chapter.source ? { source: chapter.source } : {}),
        ...(chapter.source_candidates?.length ? { source_candidates: chapter.source_candidates } : {}),
        start_block: chapter.startBlock,
        end_block: chapter.endBlock,
      }));
    reportProgress('章节提取完成，正在扫描模板字段', 40);
    checkCancelled();

    // 章节调整后旧的候选、字段定义、填写值、槽位分类与回填结果全部作废。
    await Promise.all([
      fs.rm(files.candidatesAbs, { force: true }),
      fs.rm(files.fieldsAbs, { force: true }),
      fs.rm(files.valuesAbs, { force: true }),
      fs.rm(files.finalAbs, { force: true }),
      fs.rm(files.filledAbs, { force: true }),
      fs.rm(files.textAbs, { force: true }),
      fs.rm(files.previewAbs, { force: true }),
      fs.rm(files.classificationAbs, { force: true }),
      fs.rm(files.ruleTablesAbs, { force: true }),
    ]).catch(() => undefined);

    // 扫描候选字段与模版正文 → AI 语义分类（失败回退本地确定性分类）→ apply-template-fields 生成带内容控件的最终模板与字段清单。
    // 扫描/生成失败不阻断模板抽取（仍可整本导出原样商务章节）。
    let candidates: BidTemplateCandidate[] = [];
    let templateText = '';
    let fieldCount = 0;
    const warnings = [...located.warnings];
    const requestJson = options.requestJson
      ? async (request: Record<string, unknown>) => {
          checkCancelled();
          const result = await options.requestJson!(request);
          checkCancelled();
          return result;
        }
      : undefined;
    try {
      const scanned = await service.scanTemplateFields(workspaceDir, outputRel);
      const rawCandidates = (scanned.payload as { candidates?: unknown }).candidates;
      candidates = Array.isArray(rawCandidates) ? (rawCandidates as BidTemplateCandidate[]) : [];
      templateText = scanned.templateText || '';
      await fs.writeFile(files.candidatesAbs, JSON.stringify({ ...scanned.payload, scannedAt: new Date().toISOString() }, null, 2), 'utf8');
      if (templateText) await fs.writeFile(files.textAbs, templateText, 'utf8');
    } catch (error) {
      warnings.push(`模板字段扫描失败：${error instanceof Error ? error.message : String(error)}`);
    }
    reportProgress(`已扫描 ${candidates.length} 个候选字段，正在分类槽位`, 55);
    checkCancelled();

    const credentialFactsText = await readCredentialFactText();
    const promptContext = buildPromptContext(plan, outline, credentialFactsText, leaves);
    const classified = await classifyBidTemplate({
      templateText,
      candidates,
      chapters,
      context: promptContext,
      requestJson,
      logTitle: `商务模板字段分类-${projectId}`,
    });
    reportProgress('槽位分类完成，正在回写商务模板', 80);
    checkCancelled();
    warnings.push(...classified.warnings);
    let classification = classified.classification;
    let classificationSource = classified.source;
    let aiGroupCount = classified.aiGroups;
    let aiRepairRounds = 0;

    if (hasClassificationContent(classification)) {
      const applyOnce = async (target: BidTemplateClassification): Promise<number> => {
        const request = expandTemplateClassification(target);
        const result = await service.applyTemplateFields(workspaceDir, {
          input: outputRel,
          output: bidTemplateRelativePath(BID_TEMPLATE_FINAL_NAME),
          fields_output: bidTemplateRelativePath(BID_TEMPLATE_FIELDS_NAME),
          ...request,
        });
        if (result.previewText) await fs.writeFile(files.previewAbs, result.previewText, 'utf8').catch(() => undefined);
        const definitions = readJsonFile<BidTemplateFieldDefinitions | null>(files.fieldsAbs, null);
        return Array.isArray(definitions?.fields) ? definitions!.fields!.length : request.fields.length;
      };
      try {
        fieldCount = await applyOnce(classification);
      } catch (error) {
        let message = error instanceof Error ? error.message : String(error);
        let applied = false;
        // AI 分类被 C# 拒绝时，把校验错误与上一轮分类回传 AI 修复，最多 2 轮。
        if (classified.source === 'ai' && requestJson && candidates.length) {
          for (let round = 1; round <= 2; round += 1) {
            aiRepairRounds = round;
            try {
              const repair = await repairBidTemplateClassification({
                templateText,
                candidates,
                chapters,
                previous: classification,
                error: message,
                context: promptContext,
                requestJson,
                round,
                logTitle: `商务模板字段分类-${projectId}`,
              });
              if (repair.warnings.length) warnings.push(...repair.warnings.map((item) => `AI 槽位修复第 ${round} 轮：${item}`));
              classification = repair.classification;
              fieldCount = await applyOnce(classification);
              applied = true;
              break;
            } catch (repairError) {
              message = repairError instanceof Error ? repairError.message : String(repairError);
              warnings.push(`AI 槽位分类修复第 ${round} 轮仍失败：${message}`);
            }
          }
        }
        if (!applied) {
          // 修复（或非 AI 分类）仍失败时回退本地确定性分类保证模板可用。
          if (classified.source === 'ai' && candidates.length) {
            warnings.push(`AI 槽位分类写入失败，已回退本地规则分类：${message}`);
            const fallback = buildLocalClassification(candidates, chapters);
            warnings.push(...fallback.warnings);
            classification = fallback;
            classificationSource = 'local';
            aiGroupCount = 0;
            try {
              fieldCount = await applyOnce(fallback);
            } catch (fallbackError) {
              warnings.push(`模板字段生成失败：${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`);
            }
          } else {
            warnings.push(`模板字段生成失败：${message}`);
          }
        }
      }
    }

    await fs.writeFile(files.classificationAbs, JSON.stringify({
      source: classificationSource,
      aiGroupCount,
      ...expandTemplateClassification(classification),
      warnings: classification.warnings,
      savedAt: new Date().toISOString(),
    }, null, 2), 'utf8').catch(() => undefined);

    const meta: BidTemplateMeta = {
      version: 1,
      extractedAt: new Date().toISOString(),
      sourceDocxPaths: docxPaths,
      chapters,
      warnings,
      fieldCount,
      candidateCount: candidates.length,
      classificationSource,
      aiGroupCount,
      ...(aiRepairRounds ? { aiRepairRounds } : {}),
      positionCount: classification.positions.length,
      removalCount: classification.removals.length,
      repeatCount: classification.repeats.length,
      tableExpansionCount: classification.table_expansions.length,
    };
    await fs.writeFile(files.metaAbs, JSON.stringify(meta, null, 2), 'utf8');
    reportProgress('正在做版式自检', 92);
    checkCancelled();
    // 抽取完成即做一次版式自检：字段槽位、规则表与页码引用问题写入 meta 告警，完整报告落 layout-check.json。
    try {
      const report = await checkBidTemplateLayout(projectId, { persist: true });
      if (!report.skipped) {
        meta.layoutCheck = {
          ok: report.ok,
          errors: report.summary.errors,
          warnings: report.summary.warnings,
          checkedAt: report.checkedAt || new Date().toISOString(),
        };
      }
      const messages = report.issues
        .filter((item) => item.severity === 'error' || item.severity === 'warning')
        .map((item) => `版式校验：${item.message}`);
      if (messages.length) meta.warnings.push(...messages);
      await fs.writeFile(files.metaAbs, JSON.stringify(meta, null, 2), 'utf8');
    } catch (error) {
      meta.warnings.push(`版式校验未执行：${error instanceof Error ? error.message : String(error)}`);
      await fs.writeFile(files.metaAbs, JSON.stringify(meta, null, 2), 'utf8').catch(() => undefined);
    }
    reportProgress('商务模板抽取完成', 100);
    return { ok: true, meta, fieldCount, candidateCount: candidates.length, classificationSource, candidates };
  }

  async function readBidTemplateState(projectId: number): Promise<{
    meta: BidTemplateMeta | null;
    fields: BidTemplateFieldDefinitions | null;
    candidates: BidTemplateCandidate[];
    values: Record<string, unknown> | null;
    ruleTables: BidTemplateRuleTableFill[];
    hasFilled: boolean;
    tenderSources: BidTemplateTenderSource[];
    evidenceBindings: BidTemplateEvidenceBinding[];
  }> {
    const files = pathsFor(projectId);
    const meta = readJsonFile<BidTemplateMeta | null>(files.metaAbs, null);
    const rawFields = readJsonFile<Record<string, unknown> | null>(files.fieldsAbs, null);
    // 兼容旧数据：早期 fields.json 直接存的是 scan 候选（含 candidates 数组）；新格式为字段定义（含 fields 数组）。
    const fields: BidTemplateFieldDefinitions | null = rawFields && Array.isArray(rawFields.fields)
      ? (rawFields as unknown as BidTemplateFieldDefinitions)
      : null;
    const candidates = readJsonFile<BidTemplateCandidate[]>(files.candidatesAbs, []);
    const values = readJsonFile<Record<string, unknown> | null>(files.valuesAbs, null);
    const ruleTables = readJsonFile<{ ruleTables?: BidTemplateRuleTableFill[] } | null>(files.ruleTablesAbs, null)?.ruleTables || [];
    let hasFilled = false;
    try {
      await fs.access(files.filledAbs);
      hasFilled = true;
    } catch {
      hasFilled = false;
    }
    let tenderSources: BidTemplateTenderSource[] = [];
    try {
      tenderSources = await store.listTenderSourceFiles(projectId);
    } catch {
      tenderSources = [];
    }
    return { meta, fields, candidates, values, ruleTables, hasFilled, tenderSources, evidenceBindings: readEvidenceBindings(files) };
  }

  /** 读取最终商务模板的版式（read-template-layout），字段控件以 field_id 标记，供前端按原版式预览。 */
  async function readBidTemplateLayout(projectId: number): Promise<{ layout: TemplateLayoutFile }> {
    assertHelperAvailable(service);
    const files = pathsFor(projectId);
    try {
      await fs.access(files.finalAbs);
    } catch {
      throw new Error('商务模板最终底稿不存在，请先重新抽取商务模板。');
    }
    const layout = await service.readTemplateLayout(files.workspaceDir, bidTemplateRelativePath(BID_TEMPLATE_FINAL_NAME));
    return { layout };
  }

  /**
   * 执行完整版式校验：字段槽位、章节块范围、规则表回填、字段值/规则表/目录正文的页码引用，
   * 并把结构化报告写入 layout-check.json。
   * - options.layout 已知时直接复用，避免重复调用助手；
   * - options.outline 已知时直接复用（导出前传入当前目录），否则尝试读取技术方案；
   * - options.persist === false 时不落盘（单测/临时检查用）。
   */
  async function checkBidTemplateLayout(
    projectId: number,
    options: { outline?: Array<Record<string, unknown>>; layout?: TemplateLayoutFile; persist?: boolean } = {},
  ): Promise<TemplateLayoutCheckReport> {
    const files = pathsFor(projectId);
    const state = await readBidTemplateState(projectId);
    const fieldDefs = state.fields?.fields ?? [];
    if (!fieldDefs.length) {
      const checkedAt = new Date().toISOString();
      if (options.persist !== false) await fs.rm(files.layoutCheckAbs, { force: true }).catch(() => undefined);
      return buildTemplateLayoutCheckReport([
        { severity: 'info', code: 'layout_check_skipped', message: '尚未生成商务模板字段，跳过版式校验。' },
      ], { ruleTableCount: state.ruleTables.length }, { checkedAt, skipped: true });
    }

    const extraIssues: TemplateLayoutIssue[] = [];
    let layout: TemplateLayoutFile | null = options.layout || null;
    if (!layout) {
      let finalExists = true;
      try {
        await fs.access(files.finalAbs);
      } catch {
        finalExists = false;
      }
      if (!finalExists) {
        extraIssues.push({
          severity: 'error',
          code: 'layout_template_missing',
          message: '商务模板最终底稿 template-final.docx 不存在，无法读取版式（请重新抽取商务模板）',
          path: 'template-final.docx',
        });
      } else {
        try {
          layout = await service.readTemplateLayout(files.workspaceDir, bidTemplateRelativePath(BID_TEMPLATE_FINAL_NAME));
        } catch (error) {
          extraIssues.push({
            severity: 'error',
            code: 'layout_read_failed',
            message: `读取商务模板版式失败：${error instanceof Error ? error.message : String(error)}`,
            path: 'template-final.docx',
          });
        }
      }
    }

    let outline = options.outline;
    if (!outline) {
      try {
        const plan = (await store.loadTechnicalPlan(projectId)) as unknown as { outlineData?: { outline?: unknown } };
        const loaded = plan.outlineData?.outline;
        if (Array.isArray(loaded)) outline = loaded as Array<Record<string, unknown>>;
      } catch {
        // 读不到目录时仍校验版式与规则表；有页码引用时报告会提示未校验目录。
      }
    }

    const report = checkTemplateLayout(layout, {
      // 章节块号只在 fields.json（apply-template-fields 按最终底稿写入）中才是最终块号；
      // meta.chapters 是源模版块号，不能拿来对照最终版式，缺失时跳过章节范围校验。
      chapters: state.fields?.chapters || [],
      fields: fieldDefs,
    }, {
      ruleTables: state.ruleTables,
      values: state.values,
      outline,
      extraIssues,
    });
    const finalReport: TemplateLayoutCheckReport = { ...report, checkedAt: new Date().toISOString() };
    if (options.persist !== false) {
      await fs.writeFile(files.layoutCheckAbs, `${JSON.stringify(finalReport, null, 2)}\n`, 'utf8').catch(() => undefined);
    }
    return finalReport;
  }

  /** 把图片字节写入工作区附件目录，返回 fill-template-fields 可直接使用的工作区相对路径。 */
  async function storeAttachment(files: ReturnType<typeof pathsFor>, originalName: string, buffer: Buffer): Promise<BidTemplateAttachment> {
    const original = path.basename(String(originalName || '').trim());
    const ext = path.extname(original).toLowerCase();
    validateBidTemplateAttachmentImage(original, buffer);
    await fs.mkdir(files.attachmentsDir, { recursive: true });
    const safe = original.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || `image${ext}`;
    const storedName = `${Date.now()}-${randomUUID().slice(0, 8)}-${safe.slice(0, 80)}`;
    await fs.writeFile(path.join(files.attachmentsDir, storedName), buffer);
    return { name: original, path: `${files.attachmentsRelativeDir}/${storedName}`, size: buffer.length };
  }

  /** 上传图片到当前项目的商务模板附件目录。 */
  async function saveBidTemplateAttachment(projectId: number, upload: { filename: string; buffer: Buffer }): Promise<{ attachment: BidTemplateAttachment }> {
    const attachment = await storeAttachment(pathsFor(projectId), upload.filename, upload.buffer);
    return { attachment };
  }

  /** 批量上传图片（多图）：逐张校验大小/真实图片头/尺寸上限后写入工作区附件目录。 */
  async function saveBidTemplateAttachments(
    projectId: number,
    uploads: Array<{ filename: string; buffer: Buffer }>,
  ): Promise<{ attachments: BidTemplateAttachment[] }> {
    const list = Array.isArray(uploads) ? uploads : [];
    if (!list.length) throw new Error('请选择要上传的图片文件。');
    if (list.length > BID_TEMPLATE_ATTACHMENT_MAX_FILES) {
      throw new Error(`一次最多上传 ${BID_TEMPLATE_ATTACHMENT_MAX_FILES} 张图片。`);
    }
    // 先整批校验，避免部分写入后中途失败留下不一致状态。
    for (const upload of list) {
      const original = path.basename(String(upload?.filename || '').trim());
      validateBidTemplateAttachmentImage(original, upload?.buffer as Buffer);
    }
    const files = pathsFor(projectId);
    const attachments: BidTemplateAttachment[] = [];
    for (const upload of list) {
      attachments.push(await storeAttachment(files, upload.filename, upload.buffer));
    }
    return { attachments };
  }

  /** 列出当前项目已上传的商务模板附件图片。 */
  async function listBidTemplateAttachments(projectId: number): Promise<{ attachments: BidTemplateAttachment[] }> {
    const files = pathsFor(projectId);
    let names: string[] = [];
    try {
      names = await fs.readdir(files.attachmentsDir);
    } catch {
      names = [];
    }
    const attachments: BidTemplateAttachment[] = [];
    for (const name of names.filter(isAttachmentImage).sort()) {
      try {
        const stat = await fs.stat(path.join(files.attachmentsDir, name));
        if (stat.isFile()) {
          attachments.push({ name, path: `${files.attachmentsRelativeDir}/${name}`, size: stat.size });
        }
      } catch {
        // 文件在列表期间被删除时跳过。
      }
    }
    return { attachments };
  }

  /** 解析已上传附件文件的绝对路径与 MIME（用于对话框内带鉴权预览）。 */
  async function resolveBidTemplateAttachment(projectId: number, name: string): Promise<{ absPath: string; mimeType: string }> {
    const safeName = path.basename(String(name || ''));
    if (safeName !== String(name || '') || !isAttachmentImage(safeName)) {
      throw new Error('附件图片不存在。');
    }
    const absPath = path.join(pathsFor(projectId).attachmentsDir, safeName);
    try {
      await fs.access(absPath);
    } catch {
      throw new Error('附件图片不存在。');
    }
    return { absPath, mimeType: ATTACHMENT_IMAGE_MIME[path.extname(safeName).toLowerCase()] || 'application/octet-stream' };
  }

  /** 列出资信库（公司资质 + 人员资质 + 资信库企业/人员/业绩/其他分类图片）中的全部图片，供商务模板附件选图。 */
  async function listBidTemplateAssetImages(): Promise<{ images: BidTemplateAssetImage[] }> {
    const images: BidTemplateAssetImage[] = [];
    const assetStore = createAssetLibraryStore(deps.prisma);
    const companyItems = await assetStore.listItems('company');
    for (const item of companyItems) {
      for (const file of item.files || []) {
        if (!isAttachmentImage(file.originalName)) continue;
        images.push({
          id: `company:${item.id}:${file.fileId}`,
          library: 'company',
          libraryLabel: '公司资质',
          group: item.name,
          label: item.name,
          name: file.originalName,
          itemId: item.id,
          fileId: file.fileId,
          fileUrl: `/asset-library/company/${encodeURIComponent(item.id)}/files/${encodeURIComponent(file.fileId)}`,
        });
      }
    }
    const personnelStore = createPersonnelStore(deps.prisma);
    const profiles = await personnelStore.listProfiles();
    for (const profile of profiles) {
      for (const cert of profile.certificates || []) {
        for (const file of cert.files || []) {
          if (!isAttachmentImage(file.originalName)) continue;
          images.push({
            id: `personnel:${profile.id}:${cert.id}:${file.fileId}`,
            library: 'personnel',
            libraryLabel: '人员资质',
            group: profile.name,
            label: cert.certName,
            name: file.originalName,
            itemId: profile.id,
            certId: cert.id,
            fileId: file.fileId,
            fileUrl: `/personnel/${encodeURIComponent(profile.id)}/certificates/${encodeURIComponent(cert.id)}/files/${encodeURIComponent(file.fileId)}`,
          });
        }
      }
    }
    // 资信库企业档案 / 员工分类图片（credential_images）。
    const credentialImages = await deps.prisma.credentialImage.findMany({
      orderBy: [{ ownerType: 'asc' }, { ownerId: 'asc' }, { fieldKey: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    const personnelNames = new Map(profiles.map((profile) => [profile.id, profile.name]));
    for (const row of credentialImages) {
      const isProfile = row.ownerType === 'profile';
      const isEmployee = row.ownerType === 'employee';
      if (!isProfile && !isEmployee) continue;
      images.push({
        id: `${row.ownerType}:${row.id}`,
        library: isProfile ? 'credential-profile' : 'credential-employee',
        libraryLabel: '资信库',
        group: isProfile ? '企业档案' : (personnelNames.get(row.ownerId) || '员工档案'),
        label: CREDENTIAL_IMAGE_FIELD_LABELS[row.fieldKey] || row.fieldKey,
        name: row.customName || row.originalName,
        itemId: isProfile ? '1' : row.ownerId,
        fileId: row.id,
        fileUrl: `/credential-library/images/${encodeURIComponent(row.id)}/file`,
      });
    }
    // 资信库证书 / 业绩 / 其他资料复用 asset_items 的图片（字段元数据含 fieldKey）。
    const credentialLibraries: Array<{
      library: 'company' | 'project' | 'other';
      libraryLabel: string;
    }> = [
      { library: 'project', libraryLabel: '资信库业绩' },
      { library: 'other', libraryLabel: '资信库其他资料' },
    ];
    for (const entry of credentialLibraries) {
      const items = await assetStore.listItems(entry.library);
      for (const item of items) {
        for (const file of item.files || []) {
          if (!isAttachmentImage(file.originalName)) continue;
          images.push({
            id: `${entry.library}:${item.id}:${file.fileId}`,
            library: entry.library,
            libraryLabel: entry.libraryLabel,
            group: item.name,
            label: CREDENTIAL_IMAGE_FIELD_LABELS[file.fieldKey || ''] || item.name,
            name: file.customName || file.originalName,
            itemId: item.id,
            fileId: file.fileId,
            fileUrl: `/credential-library/assets/${entry.library}/${encodeURIComponent(item.id)}/files/${encodeURIComponent(file.fileId)}`,
          });
        }
      }
    }
    return { images };
  }

  /**
   * 把资信库图片复制进当前项目的工作区附件目录（fill-template-fields 只接受工作区相对路径）。
   * 传入 fieldId 时同时记录“字段 ← 资信库来源”的证据绑定（evidence.json），供界面展示与后续核验。
   */
  async function importBidTemplateAttachmentFromAsset(
    projectId: number,
    request: Record<string, unknown>,
  ): Promise<{ attachment: BidTemplateAttachment; binding?: BidTemplateEvidenceBinding }> {
    const library = String(request.library || '').trim();
    const itemId = String(request.itemId || '').trim();
    const fileId = String(request.fileId || '').trim();
    const fieldId = String(request.fieldId || '').trim();
    const supportedLibraries = ['company', 'personnel', 'project', 'other', 'credential-profile', 'credential-employee'];
    if (!itemId || !fileId || !supportedLibraries.includes(library)) {
      throw new Error('资信库图片来源参数不完整。');
    }
    let sourceAbs = '';
    let originalName = '';
    let libraryLabel = '资信库';
    let group = '';
    let label = '';
    if (library === 'company') {
      const item = await createAssetLibraryStore(deps.prisma).getItem('company', itemId);
      const meta = item?.files.find((file) => file.fileId === fileId);
      if (!meta) throw new Error('资信库图片不存在或已被删除。');
      originalName = meta.originalName;
      sourceAbs = getAssetFilePath(undefined, 'company', itemId, fileId, meta.ext);
      libraryLabel = '公司资质';
      group = item?.name || '';
      label = CREDENTIAL_IMAGE_FIELD_LABELS[meta.fieldKey || ''] || item?.name || '';
    } else if (library === 'project' || library === 'other') {
      const item = await createAssetLibraryStore(deps.prisma).getItem(library, itemId);
      const meta = item?.files.find((file) => file.fileId === fileId);
      if (!meta) throw new Error('资信库图片不存在或已被删除。');
      originalName = meta.originalName;
      sourceAbs = getAssetFilePath(undefined, library, itemId, fileId, meta.ext);
      libraryLabel = library === 'project' ? '资信库业绩' : '资信库其他资料';
      group = item?.name || '';
      label = CREDENTIAL_IMAGE_FIELD_LABELS[meta.fieldKey || ''] || item?.name || '';
    } else if (library === 'credential-profile' || library === 'credential-employee') {
      const row = await deps.prisma.credentialImage.findUnique({ where: { id: fileId } });
      const expectedOwner = library === 'credential-profile' ? 'profile' : 'employee';
      if (!row || row.ownerType !== expectedOwner) throw new Error('资信库图片不存在或已被删除。');
      originalName = row.originalName;
      sourceAbs = getCredentialImageFile(undefined, row.fileId, row.ext);
      libraryLabel = '资信库';
      label = CREDENTIAL_IMAGE_FIELD_LABELS[row.fieldKey] || row.fieldKey;
      if (expectedOwner === 'profile') {
        group = '企业档案';
      } else {
        const profiles = await createPersonnelStore(deps.prisma).listProfiles();
        group = profiles.find((profile) => profile.id === row.ownerId)?.name || '员工档案';
      }
    } else {
      const certId = String(request.certId || '').trim();
      if (!certId) throw new Error('人员资质图片来源参数不完整。');
      const personnelStore = createPersonnelStore(deps.prisma);
      const cert = await personnelStore.getCertificate(itemId, certId);
      const meta = cert?.files.find((file) => file.fileId === fileId);
      if (!meta) throw new Error('资信库图片不存在或已被删除。');
      originalName = meta.originalName;
      sourceAbs = getPersonnelCertFile(undefined, itemId, certId, fileId, meta.ext);
      libraryLabel = '人员资质';
      const profiles = await personnelStore.listProfiles();
      group = profiles.find((profile) => profile.id === itemId)?.name || '人员资质';
      label = cert?.certName || '';
    }
    if (!isAttachmentImage(originalName)) {
      throw new Error('仅支持选择图片作为商务模板附件（PNG / JPG / JPEG / GIF / WEBP / BMP）。');
    }
    let buffer: Buffer;
    try {
      buffer = await fs.readFile(sourceAbs);
    } catch {
      throw new Error('资信库图片文件不存在或无法读取，请重新上传到资信库。');
    }
    const files = pathsFor(projectId);
    if (fieldId) {
      const definitions = readJsonFile<BidTemplateFieldDefinitions | null>(files.fieldsAbs, null);
      const field = (definitions?.fields || []).find((item) => String(item.id || '') === fieldId);
      if (!field) throw new Error('准备绑定证据的模板字段不存在，请先重新抽取商务模板。');
      if (String(field.kind || 'text') !== 'attachment') {
        throw new Error(`字段「${field.name}」不是附件字段，不能绑定图片证据。`);
      }
    }
    const attachment = await storeAttachment(files, originalName, buffer);
    let binding: BidTemplateEvidenceBinding | undefined;
    if (fieldId) {
      binding = {
        fieldId,
        library,
        libraryLabel,
        itemId,
        fileId,
        ...(String(request.certId || '').trim() ? { certId: String(request.certId || '').trim() } : {}),
        ...(group ? { group } : {}),
        ...(label ? { label } : {}),
        name: attachment.name,
        path: attachment.path,
        boundAt: new Date().toISOString(),
      };
      const bindings = readEvidenceBindings(files).filter((item) => item.fieldId !== fieldId);
      bindings.push(binding);
      await fs.mkdir(files.dir, { recursive: true });
      await writeEvidenceBindings(files, bindings);
    }
    return { attachment, ...(binding ? { binding } : {}) };
  }

  /** 当前商务模板字段的资信库证据绑定，以及资信库可用事实大项（界面提示与核验用）。 */
  async function listBidTemplateEvidence(projectId: number): Promise<{
    bindings: BidTemplateEvidenceBinding[];
    credentialFactsSections: string[];
  }> {
    const files = pathsFor(projectId);
    let credentialFactsSections: string[] = [];
    try {
      const snapshot = await loadCredentialSnapshot(deps.prisma);
      const facts = buildCredentialFacts(snapshot);
      credentialFactsSections = Object.keys(facts);
    } catch {
      credentialFactsSections = [];
    }
    return { bindings: readEvidenceBindings(files), credentialFactsSections };
  }

  /** 保存字段值并回填生成 template-filled.docx（values 需为 C# fill-template-fields 的字段值形状；ruleTables 走 rule_tables 规则表回填）。 */
  async function saveBidTemplateFields(projectId: number, values: unknown[], ruleTables: unknown[] = []): Promise<{ ok: true; filled: boolean; fieldCount: number; warnings: string[] }> {
    assertHelperAvailable(service);
    const files = pathsFor(projectId);
    const definitions = readJsonFile<BidTemplateFieldDefinitions | null>(files.fieldsAbs, null);
    const fields = Array.isArray(definitions?.fields) ? definitions!.fields! : [];
    if (!fields.length) {
      throw new Error('尚未生成商务模板字段，请先重新抽取商务模板。');
    }
    try {
      await fs.access(files.finalAbs);
    } catch {
      throw new Error('商务模板最终底稿不存在，请重新抽取商务模板。');
    }
    // 附件存在性与上限检查使用工作区实际文件，避免客户端提交越界路径/不存在文件让 C# 回填半途失败。
    const attachmentSizes = new Map<string, number>();
    try {
      const names = await fs.readdir(files.attachmentsDir);
      for (const name of names) {
        try {
          const stat = await fs.stat(path.join(files.attachmentsDir, name));
          if (stat.isFile()) attachmentSizes.set(name, stat.size);
        } catch {
          // 文件在枚举期间被删除时忽略。
        }
      }
    } catch {
      // 附件目录尚未创建时视为没有附件。
    }
    const validated = normalizeBidTemplateFieldValues(fields, values, (storedName) => {
      const size = attachmentSizes.get(storedName);
      return size === undefined ? { exists: false } : { exists: true, size };
    });
    const validationError = formatBidTemplateValidationErrors(validated.issues);
    if (validationError) throw new Error(validationError);
    const payload = validated.values;
    const normalizedRuleTables = (Array.isArray(ruleTables) ? ruleTables : [])
      .filter((item) => item && typeof item === 'object') as BidTemplateRuleTableFill[];
    const persistedRuleTables = readJsonFile<{ ruleTables?: BidTemplateRuleTableFill[] } | null>(files.ruleTablesAbs, null)?.ruleTables || [];
    const mergedRuleTables = mergeRuleTableFills(persistedRuleTables, normalizedRuleTables);
    // 保存前先做纯逻辑规则表校验：行列越界、from/like 顺序、新建表形状等问题直接以可读提示拒绝，
    // 不必等写入 Word 后才由 C# 抛错；读不到版式时保持原行为（由 C# 兜底校验）。
    let layoutForCheck: TemplateLayoutFile | null = null;
    try {
      layoutForCheck = await service.readTemplateLayout(files.workspaceDir, bidTemplateRelativePath(BID_TEMPLATE_FINAL_NAME));
    } catch {
      layoutForCheck = null;
    }
    if (layoutForCheck) {
      const ruleIssues = checkRuleTableFills(layoutForCheck, fields, mergedRuleTables)
        .filter((item) => item.severity === 'error');
      if (ruleIssues.length) {
        throw new Error(`规则表校验失败：${formatTemplateLayoutIssues(ruleIssues, 5)}`);
      }
    }
    await service.fillTemplateFields(files.workspaceDir, {
      input: bidTemplateRelativePath(BID_TEMPLATE_FINAL_NAME),
      output: bidTemplateRelativePath(BID_TEMPLATE_FILLED_NAME),
      values: payload,
      ...(mergedRuleTables.length ? { rule_tables: mergedRuleTables } : {}),
    });
    const valueMap: Record<string, unknown> = {};
    for (const item of payload) valueMap[String(item.id || '').trim()] = item;
    await fs.writeFile(files.valuesAbs, JSON.stringify(valueMap, null, 2), 'utf8');
    if (mergedRuleTables.length) {
      await fs.writeFile(files.ruleTablesAbs, JSON.stringify({ ruleTables: mergedRuleTables, savedAt: new Date().toISOString() }, null, 2), 'utf8');
    } else {
      await fs.rm(files.ruleTablesAbs, { force: true });
    }
    // 证据绑定随保存结果校准：改为其他图片、清空或留空后移除失效绑定。
    const existingBindings = readEvidenceBindings(files);
    if (existingBindings.length) {
      const reconciled = reconcileEvidenceBindings(existingBindings, payload as unknown as Array<Record<string, unknown>>);
      if (reconciled.length !== existingBindings.length) await writeEvidenceBindings(files, reconciled);
    }
    // 回填成功后做一次完整校验（含页码引用），把非阻断提示返回给界面并更新 layout-check.json。
    const warnings: string[] = [...validated.warnings];
    try {
      const report = await checkBidTemplateLayout(projectId, { layout: layoutForCheck || undefined, persist: true });
      warnings.push(...report.issues
        .filter((item) => item.severity === 'error' || item.severity === 'warning')
        .map((item) => item.message));
    } catch (error) {
      warnings.push(`版式校验未执行：${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: true, filled: true, fieldCount: payload.length, warnings };
  }

  /** 调用 AI 自动编制规则表（清单表逐行/补行 + table 槽位新建表），写入 rule_tables 并回填 Word。 */
  async function generateBidTemplateRuleTables(
    projectId: number,
    options: GenerateRuleTablesOptions = {},
  ): Promise<{
    ok: true;
    ruleTables: BidTemplateRuleTableFill[];
    tableCount: number;
    rowCount: number;
    unresolved: Array<{ table_id?: string; slot?: string; row?: number; column?: string; reason: string }>;
    warnings: string[];
    repairRounds: number;
  }> {
    assertHelperAvailable(service);
    if (!options.requestJson) throw new Error('AI 服务不可用，无法自动编制规则表。');
    const reportProgress = (message: string, progress: number) => options.onProgress?.(message, progress);
    const checkCancelled = () => {
      if (options.shouldCancel?.()) throw taskCancelledError();
    };
    reportProgress('开始编制规则表', 8);
    checkCancelled();
    let aiRound = 0;
    const requestJson = async (request: Record<string, unknown>) => {
      checkCancelled();
      aiRound += 1;
      reportProgress(`正在调用 AI 编制规则表（第 ${aiRound} 轮）`, Math.min(85, 20 + aiRound * 20));
      const result = await options.requestJson!(request);
      checkCancelled();
      return result;
    };
    const files = pathsFor(projectId);
    const definitions = readJsonFile<BidTemplateFieldDefinitions | null>(files.fieldsAbs, null);
    const fields = Array.isArray(definitions?.fields) ? definitions!.fields! : [];
    if (!fields.length) throw new Error('尚未生成商务模板字段，请先重新抽取商务模板。');
    try {
      await fs.access(files.finalAbs);
    } catch {
      throw new Error('商务模板最终底稿不存在，请重新抽取商务模板。');
    }
    const layout = await service.readTemplateLayout(files.workspaceDir, bidTemplateRelativePath(BID_TEMPLATE_FINAL_NAME));
    const specs = collectRuleTableSpecs(layout, fields);
    if (!specs.tables.length && !specs.slots.length) {
      throw new Error('当前商务模板没有可自动编制的规则表（需要 fill_by="rule" 字段或 kind="table" 表格位置）。');
    }
    const plan = (await store.loadTechnicalPlan(projectId)) as unknown as Record<string, unknown>;
    const tasks = (plan.bidAnalysisTasks || {}) as Record<string, { label?: string; status?: string; content?: string }>;
    const globalFacts = Array.isArray(plan.globalFacts) ? plan.globalFacts as Array<{ title?: string; content?: string }> : [];
    const responseRequirements = tasks.responseFileRequirements as unknown;
    const responseText = typeof responseRequirements === 'string'
      ? responseRequirements
      : String((responseRequirements as { content?: unknown } | null | undefined)?.content || '');
    const outline = ((plan.outlineData as { outline?: unknown[] } | null)?.outline || []) as Array<Record<string, unknown>>;
    const tenderMarkdown = await store.readTenderMarkdown(projectId).catch(() => '');
    // 保留已保存的普通字段值，避免 AI 回填规则表时把它们清掉。
    const existingValues = readJsonFile<Record<string, unknown> | null>(files.valuesAbs, null) || {};
    const knownIds = new Set(fields.map((field) => String(field.id || '')));
    const existingPayload = Object.values(existingValues)
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .filter((item) => knownIds.has(String(item.id || '').trim()))
      .map(toFillValue);
    // 资信库事实与可用证据图片：规则表编制据此核对证明材料页码，缺失时登记 unresolved 而不是编造。
    const credentialFactsText = await readCredentialFactText();
    let credentialImagesText = '';
    try {
      const images = (await listBidTemplateAssetImages()).images.slice(0, 160);
      credentialImagesText = images
        .map((image) => `- ${image.libraryLabel}${image.group ? ` · ${image.group}` : ''}${image.label ? ` · ${image.label}` : ''}${image.name ? `（${image.name}）` : ''}`)
        .join('\n');
    } catch {
      credentialImagesText = '';
    }
    const generated = await generateRuleTablesWithRepair({
      specs,
      context: {
        projectOverview: String(plan.projectOverview || ''),
        responseFileRequirements: responseText,
        bidAnalysisTasks: tasks,
        globalFacts,
        outline,
        tenderMarkdown,
        credentialFacts: credentialFactsText,
        credentialImages: credentialImagesText,
      },
      requestJson,
      fill: async (ruleTables) => {
        reportProgress('正在回填 Word 并校验规则表', 75);
        checkCancelled();
        // 先做纯逻辑契约校验：C# 会拒绝的越界/顺序/形状问题提前变成可读错误，由生成循环回传 AI 修复。
        const ruleIssues = checkRuleTableFills(layout, fields, ruleTables)
          .filter((item) => item.severity === 'error');
        if (ruleIssues.length) {
          throw new Error(`规则表校验失败：${formatTemplateLayoutIssues(ruleIssues, 5)}`);
        }
        await service.fillTemplateFields(files.workspaceDir, {
          input: bidTemplateRelativePath(BID_TEMPLATE_FINAL_NAME),
          output: bidTemplateRelativePath(BID_TEMPLATE_FILLED_NAME),
          values: existingPayload,
          rule_tables: ruleTables,
        });
      },
    });
    await fs.writeFile(files.ruleTablesAbs, JSON.stringify({
      ruleTables: generated.ruleTables,
      unresolved: generated.unresolved,
      warnings: generated.warnings,
      repairRounds: generated.repairRounds,
      generatedAt: new Date().toISOString(),
    }, null, 2), 'utf8');
    let warnings = [...generated.warnings];
    try {
      const report = await checkBidTemplateLayout(projectId, { layout, outline, persist: true });
      warnings = [
        ...warnings,
        ...report.issues
          .filter((item) => item.severity === 'error' || item.severity === 'warning')
          .map((item) => `版式校验：${item.message}`),
      ];
    } catch (error) {
      warnings.push(`版式校验未执行：${error instanceof Error ? error.message : String(error)}`);
    }
    reportProgress('规则表编制完成', 100);
    return {
      ok: true,
      ruleTables: generated.ruleTables,
      tableCount: generated.tableCount,
      rowCount: generated.rowCount,
      unresolved: generated.unresolved,
      warnings,
      repairRounds: generated.repairRounds,
    };
  }

  /**
   * 导出时解析商务模板：优先使用已填写的 template-filled.docx，其次带字段控件的 template-final.docx，
   * 最后原始 template-source.docx；章节范围优先取字段清单里的最终章节（apply 后块号会变化），
   * 按当前大纲活跃章节过滤。
   */
  async function resolveBidTemplateForExport(projectId: number, activeChapterIds?: Set<string>): Promise<{
    input: string;
    chapters: BidTemplateChapterMeta[];
  } | null> {
    const files = pathsFor(projectId);
    const meta = readJsonFile<BidTemplateMeta | null>(files.metaAbs, null);
    if (!meta || !Array.isArray(meta.chapters) || !meta.chapters.length) return null;
    const definitions = readJsonFile<BidTemplateFieldDefinitions | null>(files.fieldsAbs, null);
    const definitionChapters = Array.isArray(definitions?.chapters) ? definitions!.chapters! : [];
    let input = '';
    let chaptersSource = meta.chapters;
    try {
      await fs.access(files.filledAbs);
      input = bidTemplateRelativePath(BID_TEMPLATE_FILLED_NAME);
      if (definitionChapters.length) chaptersSource = definitionChapters;
    } catch {
      try {
        await fs.access(files.finalAbs);
        input = bidTemplateRelativePath(BID_TEMPLATE_FINAL_NAME);
        if (definitionChapters.length) chaptersSource = definitionChapters;
      } catch {
        try {
          await fs.access(files.sourceAbs);
          input = bidTemplateRelativePath(BID_TEMPLATE_SOURCE_NAME);
        } catch {
          return null;
        }
      }
    }
    const chapters = chaptersSource
      .map((chapter) => ({
        id: String(chapter.id || ''),
        title: String(chapter.title || ''),
        auto_fill: chapter.auto_fill !== false,
        ...(chapter.rule_page ? { rule_page: true } : {}),
        ...(chapter.orientation === 'landscape' || chapter.orientation === 'portrait' ? { orientation: chapter.orientation } : {}),
        ...(typeof chapter.heading === 'boolean' ? { heading: chapter.heading } : {}),
        start_block: Number(chapter.start_block || 0),
        end_block: Number(chapter.end_block || 0),
      }))
      .filter((chapter) => !activeChapterIds || !chapter.id || activeChapterIds.has(chapter.id));
    if (!chapters.length) return null;
    return { input, chapters };
  }

  return {
    extractBidTemplate,
    readBidTemplateState,
    readBidTemplateLayout,
    checkBidTemplateLayout,
    saveBidTemplateFields,
    generateBidTemplateRuleTables,
    saveBidTemplateAttachment,
    saveBidTemplateAttachments,
    listBidTemplateAttachments,
    resolveBidTemplateAttachment,
    listBidTemplateAssetImages,
    importBidTemplateAttachmentFromAsset,
    listBidTemplateEvidence,
    resolveBidTemplateForExport,
  };
}
