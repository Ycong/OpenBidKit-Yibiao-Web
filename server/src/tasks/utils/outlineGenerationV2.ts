// 完整多阶段目录生成 V2 的纯逻辑层（移植自桌面 outlineGenerationTaskV2.cjs）。
// 文件内部保持桌面 snake_case 协议；最终落库前由 runner 转回 Web 的 camelCase。
// 与桌面差异：
//  - extractAppendixSpecs 独立移植在 technical-plan/appendixSpecs.ts 并由 runner 接入；v2/legacy 正文生成通过 readAppendixSpecs 消费；
//  - 阶段推进由 Web runner 以一次 runTask 一个阶段 + persistent_task resume 等价实现；
//  - 模板抽取走 Web 现有 extractBidTemplate，不做桌面并行/定位 Agent。
import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { collectOutlineLeaves } from '../../technical-plan/outlineModes';
import { numberOutline } from '../../technical-plan/outlineNodeClassification';
import {
  ENGINEERING_APPENDIX_RULE,
  LEAF_CATEGORY_RULE,
  SELECTION_ONLY_FIELDS,
  OUTLINE_BASES,
  V2_CONTENT_MODES,
  validateFormatOutline,
  validateAttachedNodeSources,
} from './outlineFormatExtraction';

export const DEFAULT_ESTIMATED_SECTION_WORDS = 3000;
export const OUTLINE_OUTPUT_FILE = 'outline.json';
export const TECHNICAL_SCORE_GROUPS_FILE = 'technical-score-groups.json';
export const SCORE_DIRECTORY_PLAN_FILE = 'score-directory-plan.json';
export const LEAF_ALLOCATION_FILE = 'leaf-allocation.json';
export const LEAF_ALLOCATION_CONTEXT_FILE = 'leaf-allocation-context.json';
export const OUTLINE_REVIEW_FILE = 'outline-review.json';
export const OUTLINE_REVIEW_CONTEXT_FILE = 'outline-review-context.json';

export type V2Stage = 'initial-outline' | 'score-planning' | 'leaf_allocation' | 'children_generation' | 'leaf_adjustment' | 'outline_review';

export const STAGE_OUTPUT_FILES: Record<V2Stage, string[]> = {
  'initial-outline': [OUTLINE_OUTPUT_FILE],
  'score-planning': [TECHNICAL_SCORE_GROUPS_FILE, SCORE_DIRECTORY_PLAN_FILE],
  leaf_allocation: [LEAF_ALLOCATION_FILE],
  children_generation: [OUTLINE_OUTPUT_FILE],
  leaf_adjustment: [OUTLINE_OUTPUT_FILE],
  outline_review: [OUTLINE_OUTPUT_FILE, OUTLINE_REVIEW_FILE],
};

export const AI_CONTENT_MODE = 'ai-generate';
export const INLINE_STRUCTURE_MAX_CHARS = 200000;
export const INLINE_STAGE_FILES_MAX_CHARS = 80000;
export const CONFIRMED_OUTLINE_LOCKED_STAGES = new Set(['children_generation', 'leaf_adjustment', 'outline_review']);
export const ORIGINAL_ONLY_DIRECTORY_RULE = '目录来源仅限原方案.md：提取并补齐原方案中实际存在的目录，保留其顺序和层级；不得依据其他资料或专业经验新增原方案中不存在的章节，也不得为凑字数或小节数量新增、拆分章节。';

export const NODE_ID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const RULE_BASES = ['technical', 'business', 'both'] as const;
const CONTENT_MODES: string[] = [...V2_CONTENT_MODES];

export interface V2OutlineNode {
  id: string | null;
  number?: string;
  title: string;
  description: string;
  content_mode?: string;
  rule_basis?: string;
  children?: V2OutlineNode[];
  source?: { source?: string; start: number; end: number };
  post_award?: boolean;
  [key: string]: unknown;
}

export interface ValidationIssue {
  severity: 'blocking';
  file: string;
  path?: string;
  message: string;
}

export interface ValidationReport {
  value: any;
  issues: ValidationIssue[];
}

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

function createDirectoryNodeSchema(level: number, formatFields = false): Record<string, unknown> {
  const baseProperties: Record<string, unknown> = {
    id: { anyOf: [{ type: 'string', pattern: NODE_ID_PATTERN }, { type: 'null' }] },
    number: { type: 'string' },
    title: { type: 'string', minLength: 1 },
    description: { type: 'string', minLength: 1 },
    ...(formatFields ? {
      source: SOURCE_RANGE_SCHEMA,
      post_award: { type: 'boolean' },
    } : {}),
  };
  const baseRequired = ['id', 'title', 'description'];
  const leafSchema: Record<string, unknown> = {
    type: 'object',
    required: [...baseRequired, 'content_mode'],
    additionalProperties: false,
    properties: {
      ...baseProperties,
      content_mode: { type: 'string', enum: CONTENT_MODES },
      rule_basis: { type: 'string', enum: RULE_BASES },
    },
    allOf: [
      { if: { properties: { content_mode: { const: 'rule-page' } }, required: ['content_mode'] }, then: { properties: { rule_basis: { type: 'string', enum: RULE_BASES } }, required: ['rule_basis'] } },
    ],
  };
  if (level < 6) {
    const branchSchema: Record<string, unknown> = {
      type: 'object',
      required: [...baseRequired, 'children'],
      additionalProperties: false,
      properties: {
        ...baseProperties,
        children: {
          type: 'array',
          minItems: 1,
          items: createDirectoryNodeSchema(level + 1, formatFields),
        },
      },
    };
    return { oneOf: [leafSchema, branchSchema] };
  }
  return leafSchema;
}

const ROOT_NODE_SCHEMA = createDirectoryNodeSchema(1, false);

export const OUTLINE_JSON_SCHEMA = {
  type: 'object',
  required: ['outline'],
  additionalProperties: false,
  properties: {
    outline: {
      type: 'array',
      minItems: 1,
      items: ROOT_NODE_SCHEMA,
    },
  },
};

export const STANDALONE_TECH_INITIAL_SCHEMA = {
  type: 'object',
  required: ['outline'],
  additionalProperties: false,
  properties: {
    outline: {
      type: 'array',
      minItems: 1,
      items: createDirectoryNodeSchema(1, true),
    },
  },
};

export const FORMAT_OUTLINE_JSON_SCHEMA = {
  type: 'object',
  required: ['basis', 'format_scope', 'outline'],
  additionalProperties: false,
  properties: {
    basis: { type: 'string', enum: OUTLINE_BASES },
    format_scope: { anyOf: [{ type: 'array', minItems: 1, items: SOURCE_RANGE_SCHEMA }, { type: 'null' }] },
    outline: {
      type: 'array',
      minItems: 1,
      items: createDirectoryNodeSchema(1, true),
    },
  },
};

export const TECHNICAL_SCORE_GROUPS_SCHEMA = {
  type: 'object',
  required: ['groups'],
  additionalProperties: false,
  properties: {
    groups: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['requirement_id', 'title', 'description', 'detail_points'],
        additionalProperties: false,
        properties: {
          requirement_id: { type: 'string', pattern: '^R[1-9]\\d*$' },
          title: { type: 'string', minLength: 1 },
          description: { type: 'string', minLength: 1 },
          detail_points: {
            type: 'array',
            minItems: 1,
            items: { type: 'string', minLength: 1 },
          },
        },
      },
    },
  },
};

export const SCORE_DIRECTORY_PLAN_SCHEMA = {
  type: 'object',
  required: ['allow_root_changes', 'branches', 'extra_titles'],
  additionalProperties: false,
  properties: {
    allow_root_changes: { type: 'boolean' },
    branches: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['node_id', 'node_title', 'score_item_level', 'mappings'],
        additionalProperties: false,
        properties: {
          node_id: { anyOf: [{ type: 'string', pattern: NODE_ID_PATTERN }, { type: 'null' }] },
          node_title: { type: 'string', minLength: 1 },
          score_item_level: { type: 'integer', minimum: 1, maximum: 6 },
          mappings: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['requirement_id', 'target_title'],
              additionalProperties: false,
              properties: {
                requirement_id: { type: 'string', pattern: '^R[1-9]\\d*$' },
                target_title: { type: 'string', minLength: 1 },
                additional_titles: {
                  type: 'array',
                  minItems: 1,
                  items: { type: 'string', minLength: 1 },
                },
                adjustment_note: { type: 'string' },
              },
            },
          },
        },
      },
    },
    extra_titles: {
      type: 'array',
      items: {
        type: 'object',
        required: ['node_id', 'title', 'reason'],
        additionalProperties: false,
        properties: {
          node_id: { type: 'string', minLength: 1 },
          title: { type: 'string', minLength: 1 },
          reason: { type: 'string', minLength: 1 },
        },
      },
    },
  },
};

export const OUTLINE_REVIEW_SCHEMA = {
  type: 'object',
  required: ['status', 'issues', 'user_feedback', 'summary'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['passed', 'simple_fix', 'user_feedback', 'user_refuse'] },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['category', 'problem', 'repair', 'confirmation_required'],
        additionalProperties: false,
        properties: {
          category: {
            type: 'string',
            enum: ['leaf-count', 'score-coverage', 'duplicate-directory', 'professional-structure'],
          },
          problem: { type: 'string', minLength: 1 },
          repair: { type: 'string', minLength: 1 },
          confirmation_required: { type: 'boolean' },
        },
      },
    },
    user_feedback: { type: 'string' },
    summary: { type: 'string', minLength: 1 },
  },
};

export function createLeafAllocationSchema(): Record<string, unknown> {
  return {
    oneOf: [
      {
        type: 'object',
        required: ['mode', 'target_ai_leaf_count', 'fixed_ai_leaf_count', 'allocatable_ai_leaf_count', 'allocations'],
        additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: ['allocated'] },
          target_ai_leaf_count: { type: 'integer', minimum: 1 },
          fixed_ai_leaf_count: { type: 'integer', minimum: 0 },
          allocatable_ai_leaf_count: { type: 'integer', minimum: 1 },
          allocations: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['node_id', 'leaf_count'],
              additionalProperties: false,
              properties: {
                node_id: { type: 'string', minLength: 1 },
                leaf_count: { type: 'integer', minimum: 1 },
              },
            },
          },
        },
      },
      {
        type: 'object',
        required: ['mode', 'target_ai_leaf_count', 'fixed_ai_leaf_count', 'allocatable_ai_leaf_count', 'allocations'],
        additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: ['agent-decides'] },
          target_ai_leaf_count: { type: 'null' },
          fixed_ai_leaf_count: { type: 'integer', minimum: 0 },
          allocatable_ai_leaf_count: { type: 'null' },
          allocations: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['node_id'],
              additionalProperties: false,
              properties: {
                node_id: { type: 'string', minLength: 1 },
              },
            },
          },
        },
      },
    ],
  };
}

const outputAjv = new Ajv({ allErrors: true, strict: true });
const validateOutlineSchema = outputAjv.compile(OUTLINE_JSON_SCHEMA);
const validateStandaloneTechInitialSchema = outputAjv.compile(STANDALONE_TECH_INITIAL_SCHEMA);
const validateFormatOutlineSchema = outputAjv.compile(FORMAT_OUTLINE_JSON_SCHEMA);
const validateTechnicalScoreGroupsSchema = outputAjv.compile(TECHNICAL_SCORE_GROUPS_SCHEMA);
const validateScoreDirectoryPlanSchema = outputAjv.compile(SCORE_DIRECTORY_PLAN_SCHEMA);
const validateOutlineReviewSchema = outputAjv.compile(OUTLINE_REVIEW_SCHEMA);
const validateLeafAllocationSchema = outputAjv.compile(createLeafAllocationSchema());

export function formatProgressTitle(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function normalizeWordControlOptions(value: unknown): { minimumWords: number; maximumWords: number; sectionWords: number } {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const integer = (input: unknown) => {
    const number = Number(input);
    return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
  };
  return {
    minimumWords: integer(raw.minimumWords),
    maximumWords: integer(raw.maximumWords),
    sectionWords: integer(raw.sectionWords),
  };
}

/** 把 Web 现有「万」单位的字数控制转换为桌面 v2 使用的实际字数。 */
export function wordControlOptionsFromWeb(value: unknown): { minimumWords: number; maximumWords: number; sectionWords: number } {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const toWords = (input: unknown) => {
    const number = Number(input);
    return Number.isFinite(number) && number > 0 ? Math.round(number * 10000) : 0;
  };
  return {
    minimumWords: toWords(raw.minWordsWan ?? raw.minimumWords),
    maximumWords: toWords(raw.maxWordsWan ?? raw.maximumWords),
    sectionWords: toWords(raw.wordsPerSectionWan ?? raw.sectionWords),
  };
}

export function deriveTargetLeafCount(options: { minimumWords: number; maximumWords: number; sectionWords: number }): number | null {
  const sectionWords = options.sectionWords > 0 ? options.sectionWords : DEFAULT_ESTIMATED_SECTION_WORDS;
  if (options.minimumWords > 0 && options.maximumWords > 0) {
    return Math.ceil(((options.minimumWords + options.maximumWords) / 2) / sectionWords);
  }
  if (options.maximumWords > 0) {
    return Math.floor(options.maximumWords / sectionWords) - 2;
  }
  if (options.minimumWords > 0) {
    return Math.ceil(options.minimumWords / sectionWords) + 2;
  }
  return null;
}

export function enforceMinimumLeafTarget(targetLeafCount: number | null, fixedAiLeafCount: number, technicalBranchCount: number): number | null {
  if (targetLeafCount === null) return null;
  const minimumLeafCount = fixedAiLeafCount + technicalBranchCount;
  return Math.max(targetLeafCount, minimumLeafCount);
}

function ruleBasisFields(item: any): Record<string, unknown> {
  return item?.content_mode === 'rule-page' && (RULE_BASES as readonly string[]).includes(item?.rule_basis)
    ? { rule_basis: item.rule_basis }
    : {};
}

/** Agent 只能沿用已提供的 ID；新节点填 null，由程序一次性分配 UUID。保留稳定身份并仅重算 number。 */
export function acceptAgentOutline(items: any[], knownIds: Set<any> = new Set(), options: { keepFields?: readonly string[] } = {}): any[] {
  const keepFields = options.keepFields || [];
  const seen = new Set<string>();
  const visit = (nodes: any[]): any[] => (nodes || []).map((item) => {
    if (item.id !== null && !knownIds.has(item.id)) throw new Error(`目录包含未知 ID：${item.id}；新节点请使用 id:null`);
    const id = item.id === null ? randomUUID() : String(item.id);
    if (seen.has(id)) throw new Error(`目录 ID 重复：${id}`);
    seen.add(id);
    const branch = Array.isArray(item.children) && item.children.length > 0;
    return {
      id,
      title: String(item.title || '').trim(),
      description: String(item.description || '').trim(),
      ...Object.fromEntries(keepFields.filter((field) => item[field] !== undefined).map((field) => [field, item[field]])),
      ...(branch ? { children: visit(item.children) } : {
        content_mode: item.content_mode,
        ...ruleBasisFields(item),
      }),
    };
  });
  return numberOutline(visit(items));
}

export function collectOutlineIds(items: any[], ids: Set<string> = new Set()): Set<string> {
  for (const item of items || []) {
    ids.add(item.id);
    collectOutlineIds(item.children || [], ids);
  }
  return ids;
}

export function findOutlineNode(items: any[], id: string): any | null {
  for (const item of items || []) {
    if (item.id === id) return item;
    const found = findOutlineNode(item.children || [], id);
    if (found) return found;
  }
  return null;
}

export function stripOutlineFields(items: any[], fields: readonly string[]): any[] {
  return (items || []).map((item) => {
    const next = Object.fromEntries(Object.entries(item).filter(([key]) => !fields.includes(key)));
    return item.children?.length ? { ...next, children: stripOutlineFields(item.children, fields) } : next;
  });
}

export function buildFinalOutline(candidate: any, knownIds: Set<string> = new Set()): { outline: any[] } {
  return { outline: acceptAgentOutline(candidate?.outline || [], knownIds) };
}

export function validateJsonOutput(content: unknown, file: string, validate?: any): ValidationReport {
  const text = String(content || '').trim();
  if (!text) return { value: null, issues: [{ severity: 'blocking', file, message: `${file} 未写入或内容为空，请写入完整的 JSON` }] };
  let generated: unknown;
  try {
    generated = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { value: null, issues: [{ severity: 'blocking', file, message: `${file}不是合法 JSON：${error.message}` }] };
  }
  return {
    value: generated,
    issues: !validate || validate(generated) ? [] : validate.errors.map((item: any) => ({
      severity: 'blocking', file, path: item.instancePath || '/',
      message: `${file} 不符合结构要求：${item.instancePath || '/'} ${item.message}`,
    })),
  };
}

export function collectOutlineIdIssues(outline: any, knownIds: Set<string>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set();
  const pricedBoqLeaves: Array<{ path: string; title: string }> = [];
  const visit = (items: any, parentPath: string) => {
    if (!Array.isArray(items)) {
      issues.push({ severity: 'blocking', file: OUTLINE_OUTPUT_FILE, path: parentPath, message: `目录结构错误：${parentPath} 必须是数组` });
      return;
    }
    items.forEach((item: any, index: number) => {
      const nodePath = `${parentPath}/${index}`;
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        issues.push({ severity: 'blocking', file: OUTLINE_OUTPUT_FILE, path: nodePath, message: `目录结构错误：${nodePath} 必须是非空对象` });
        return;
      }
      if (item.id !== null) {
        if (!knownIds.has(item.id)) {
          issues.push({ severity: 'blocking', file: OUTLINE_OUTPUT_FILE, path: `${nodePath}/id`, message: `目录包含未知 ID：${item.id}；新节点请使用 id:null` });
        }
        if (seen.has(item.id)) {
          issues.push({ severity: 'blocking', file: OUTLINE_OUTPUT_FILE, path: `${nodePath}/id`, message: `目录 ID 重复：${item.id}` });
        }
        seen.add(item.id);
      }
      if (item.children?.length) {
        visit(item.children, `${nodePath}/children`);
      } else if (item.content_mode === 'priced-boq') {
        pricedBoqLeaves.push({ path: nodePath, title: String(item.title || '').trim() });
      }
    });
  };
  visit(outline || [], '/outline');
  if (pricedBoqLeaves.length > 1) {
    const listed = pricedBoqLeaves.map((entry) => `${entry.path}（${entry.title || '未命名'}）`).join('、');
    issues.push({
      severity: 'blocking',
      file: OUTLINE_OUTPUT_FILE,
      path: pricedBoqLeaves[1].path,
      message: `全目录最多只能有 1 个 content_mode="priced-boq"（已标价工程量清单）叶子节点，当前出现了 ${pricedBoqLeaves.length} 个：${listed}；请将投标总价扉页与已标价工程量清单计价表合并为唯一的 1 个 priced-boq 叶子节点`,
    });
  }
  return issues;
}

export function validateOutlineOutput(content: unknown, knownIds: Set<string> = new Set(), options: { checkSchema?: boolean } = {}): ValidationReport {
  const report = validateJsonOutput(content, OUTLINE_OUTPUT_FILE, options.checkSchema === false ? null : validateOutlineSchema);
  if (report.issues.length) return report;
  report.issues.push(...collectOutlineIdIssues(report.value?.outline, knownIds));
  if (!report.issues.length) report.value = buildFinalOutline(report.value, knownIds);
  return report;
}

export function validateStandaloneTechInitialOutput(content: unknown, structure: any): ValidationReport {
  const report = validateJsonOutput(content, OUTLINE_OUTPUT_FILE, structure ? validateStandaloneTechInitialSchema : validateOutlineSchema);
  if (report.issues.length) return report;
  report.issues.push(...collectOutlineIdIssues(report.value?.outline, new Set()));
  if (!report.issues.length && structure) {
    report.issues.push(...validateAttachedNodeSources(report.value.outline, structure, OUTLINE_OUTPUT_FILE));
  }
  if (!report.issues.length) {
    report.value = {
      outline: acceptAgentOutline(report.value.outline, new Set(), { keepFields: SELECTION_ONLY_FIELDS }),
    };
  }
  return report;
}

export function validateFormatOutlineOutput(content: unknown, structure: any): ValidationReport {
  const report = validateJsonOutput(content, OUTLINE_OUTPUT_FILE, validateFormatOutlineSchema);
  if (report.issues.length) return report;
  report.issues.push(...collectOutlineIdIssues(report.value.outline, new Set()));
  if (!report.issues.length) report.issues.push(...validateFormatOutline(report.value, structure, OUTLINE_OUTPUT_FILE));
  if (!report.issues.length) {
    report.value = {
      basis: report.value.basis,
      format_scope: report.value.format_scope,
      outline: acceptAgentOutline(report.value.outline, new Set(), { keepFields: SELECTION_ONLY_FIELDS }),
    };
  }
  return report;
}

function normalizeAnchorTitle(value: unknown): string {
  return String(value || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

function collectInPlaceBodyAnchorIds(items: any[], ids: Set<string> = new Set()): Set<string> {
  for (const item of items || []) {
    const children = item.children || [];
    if (children.length >= 2) {
      const first = children[0];
      const hasOtherModeSibling = children.slice(1).some((sibling: any) => sibling.content_mode !== AI_CONTENT_MODE);
      if (
        !first.children?.length
        && first.content_mode === AI_CONTENT_MODE
        && hasOtherModeSibling
        && normalizeAnchorTitle(first.title) === normalizeAnchorTitle(item.title)
      ) {
        ids.add(first.id);
      }
    }
    if (children.length) collectInPlaceBodyAnchorIds(children, ids);
  }
  return ids;
}

function flattenInPlaceBodyAnchors(items: any[], anchorIds: Set<string>): any[] {
  if (!anchorIds?.size) return items;
  const visit = (nodes: any[]): any[] => (nodes || []).map((item) => {
    if (!item.children?.length) return item;
    const nextChildren = visit(item.children).flatMap((child) => (
      anchorIds.has(child.id) && child.children?.length ? child.children : [child]
    ));
    return { ...item, children: nextChildren };
  });
  return numberOutline(visit(items));
}

function confirmedNodeFields(item: any): string {
  const leaf = !item?.children?.length;
  return JSON.stringify([
    String(item?.title || '').trim(),
    String(item?.description || '').trim(),
    leaf ? item?.content_mode : '',
    leaf && item?.content_mode === 'rule-page' ? item?.rule_basis || '' : '',
  ]);
}

function isSameConfirmedTree(actual: any, expected: any): boolean {
  const actualChildren = actual?.children || [];
  const expectedChildren = expected?.children || [];
  return actual?.id === expected?.id
    && confirmedNodeFields(actual) === confirmedNodeFields(expected)
    && actualChildren.length === expectedChildren.length
    && expectedChildren.every((child: any, index: number) => isSameConfirmedTree(actualChildren[index], child));
}

function validateScorePlanningOutline(content: unknown, scoreDirectoryPlan: any, confirmedOutline: any[]): ValidationReport {
  const report = validateOutlineOutput(content, collectOutlineIds(confirmedOutline));
  if (report.issues.length) return { value: null, issues: report.issues };
  const issues: ValidationIssue[] = [];
  const addIssue = (file: string, path: string, message: string) => issues.push({ severity: 'blocking', file, path, message });
  const confirmedRootIds = new Set(confirmedOutline.map((item: any) => item.id));
  const confirmedLeafIds = new Set(collectOutlineLeaves(confirmedOutline).map(({ item }: any) => item.id));
  const roots = report.value.outline;
  const keptRoots = roots.filter((item: any) => confirmedRootIds.has(item.id));
  const newRoots = roots.filter((item: any) => !confirmedRootIds.has(item.id));
  const keptUnchanged = keptRoots.length === confirmedOutline.length
    && keptRoots.every((item: any, index: number) => isSameConfirmedTree(item, confirmedOutline[index]));
  if (!keptUnchanged) {
    addIssue(OUTLINE_OUTPUT_FILE, '/outline', `${OUTLINE_OUTPUT_FILE} 中已提取锁定的目录必须全部原样保留，id、title、description、content_mode、rule_basis、层级和相对顺序均不得修改；本阶段只能插入经用户批准新增的一级目录`);
  }
  const titleCounts = new Map<string, number>();
  roots.forEach((item: any) => titleCounts.set(item.title, (titleCounts.get(item.title) || 0) + 1));
  newRoots.forEach((item: any) => {
    if (item.children?.length) {
      addIssue(OUTLINE_OUTPUT_FILE, '/outline', `新增一级目录「${item.title}」本阶段不得包含 children`);
    }
    if (item.content_mode !== AI_CONTENT_MODE) {
      addIssue(OUTLINE_OUTPUT_FILE, '/outline', `新增一级目录「${item.title}」必须设置 content_mode=${AI_CONTENT_MODE}`);
    }
    if ((titleCounts.get(item.title) || 0) > 1) {
      addIssue(OUTLINE_OUTPUT_FILE, '/outline', `新增一级目录「${item.title}」与其他一级目录标题重复，请使用唯一标题`);
    }
  });

  const allowRootChanges = scoreDirectoryPlan?.allow_root_changes === true;
  if (newRoots.length && !allowRootChanges) {
    addIssue(SCORE_DIRECTORY_PLAN_FILE, '/allow_root_changes', `${OUTLINE_OUTPUT_FILE} 新增了一级目录，但 allow_root_changes 不是 true；只有用户明确批准一级目录调整时才能新增`);
  }
  const newRootsByTitle = new Map(newRoots.map((item: any) => [item.title, item]));
  const newRootReferences = new Map<string, number>();
  const branches = (scoreDirectoryPlan?.branches || []).map((branch: any, index: number) => {
    const path = `/branches/${index}/node_id`;
    if (branch.node_id !== null) {
      if (!confirmedLeafIds.has(branch.node_id)) {
        addIssue(SCORE_DIRECTORY_PLAN_FILE, path, `${SCORE_DIRECTORY_PLAN_FILE} 的 node_id「${branch.node_id}」不是已确认目录中的叶子节点 id；技术方案只能挂载在已确认的叶子节点上，请从 ${OUTLINE_OUTPUT_FILE} 复制`);
      }
      return branch;
    }
    if (!allowRootChanges) {
      addIssue(SCORE_DIRECTORY_PLAN_FILE, path, `${SCORE_DIRECTORY_PLAN_FILE} 中 node_id 为 null 仅用于用户批准新增的一级目录，当前 allow_root_changes 不是 true`);
      return branch;
    }
    const root = newRootsByTitle.get(branch.node_title);
    if (!root) {
      addIssue(SCORE_DIRECTORY_PLAN_FILE, path, `${SCORE_DIRECTORY_PLAN_FILE} 中 node_id 为 null 的分支「${branch.node_title}」在 ${OUTLINE_OUTPUT_FILE} 中没有标题完全一致、id 为 null 的新增一级目录`);
      return branch;
    }
    newRootReferences.set((root as any).id, (newRootReferences.get((root as any).id) || 0) + 1);
    return { ...branch, node_id: (root as any).id };
  });
  newRoots.forEach((item: any) => {
    if (newRootReferences.get(item.id) !== 1) {
      addIssue(SCORE_DIRECTORY_PLAN_FILE, '/branches', `新增一级目录「${item.title}」必须在 ${SCORE_DIRECTORY_PLAN_FILE} 中恰好对应一个分支：node_id 填 null，node_title 与该目录标题完全一致`);
    }
  });
  (scoreDirectoryPlan?.extra_titles || []).forEach((item: any, index: number) => {
    if (!confirmedLeafIds.has(item.node_id)) {
      addIssue(SCORE_DIRECTORY_PLAN_FILE, `/extra_titles/${index}/node_id`, `${SCORE_DIRECTORY_PLAN_FILE} 中 extra_titles 的 node_id「${item.node_id}」不是已确认目录中的叶子节点 id`);
    }
  });
  if (issues.length) return { value: null, issues };
  return {
    value: {
      [OUTLINE_OUTPUT_FILE]: { outline: roots },
      [SCORE_DIRECTORY_PLAN_FILE]: { ...scoreDirectoryPlan, branches },
    },
    issues,
  };
}

function collectConfirmedOutlineIssues(items: any[], confirmedOutline: any[], anchorNodeIds: Set<string>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const addIssue = (message: string) => issues.push({ severity: 'blocking', file: OUTLINE_OUTPUT_FILE, path: '/outline', message });
  const actualNodes = new Map<string, { node: any; parentId: string | null; position: number }>();
  const indexNodes = (nodes: any[], parentId: string | null) => (nodes || []).forEach((node: any, position: number) => {
    actualNodes.set(node.id, { node, parentId, position });
    indexNodes(node.children || [], node.id);
  });
  indexNodes(items, null);

  const visit = (expectedNodes: any[], parentId: string | null) => {
    let previousPosition = -1;
    expectedNodes.forEach((expected: any) => {
      const found = actualNodes.get(expected.id);
      if (!found) {
        addIssue(`已锁定目录「${expected.title}」被删除或更换了 id，必须原样保留`);
        return;
      }
      if (found.parentId !== parentId) {
        addIssue(`已锁定目录「${expected.title}」的上级目录被改变，必须保持原有层级`);
      } else {
        if (found.position < previousPosition) addIssue(`已锁定目录「${expected.title}」的相对顺序被改变，必须保持原有顺序`);
        previousPosition = found.position;
      }
      const { node } = found;
      if (String(node.title || '').trim() !== String(expected.title || '').trim()
        || String(node.description || '').trim() !== String(expected.description || '').trim()) {
        addIssue(`已锁定目录「${expected.title}」的标题或说明被修改，必须保持不变`);
      }
      if (expected.children?.length) {
        visit(expected.children, expected.id);
      } else if (!anchorNodeIds.has(expected.id) && (node.children?.length || node.content_mode !== expected.content_mode
        || (node.rule_basis || '') !== (expected.rule_basis || ''))) {
        addIssue(`已锁定目录「${expected.title}」不是技术方案挂载节点，不得增加子目录或修改分类`);
      }
    });
  };
  visit(confirmedOutline, null);

  const confirmedIds = collectOutlineIds(confirmedOutline);
  for (const [id, { node, parentId }] of actualNodes) {
    if (confirmedIds.has(id)) continue;
    let ancestorId: string | null = parentId;
    while (ancestorId && !anchorNodeIds.has(ancestorId)) ancestorId = actualNodes.get(ancestorId)?.parentId || null;
    if (!ancestorId) addIssue(`新增目录「${node.title}」只能位于技术方案挂载节点之下`);
  }
  return issues;
}

function synchronizeScoreDirectoryPlan(scoreDirectoryPlan: any, items: any[]): any {
  return {
    ...scoreDirectoryPlan,
    branches: (scoreDirectoryPlan?.branches || []).map((branch: any) => {
      const node = findOutlineNode(items, branch.node_id);
      return node ? { ...branch, node_title: node.title } : branch;
    }),
  };
}

export function countAiLeaves(items: any[]): number {
  return (items || []).reduce((total, item) => (
    Array.isArray(item?.children) && item.children.length
      ? total + countAiLeaves(item.children)
      : total + (item?.content_mode === AI_CONTENT_MODE ? 1 : 0)
  ), 0);
}

export function collectAiLeaves(items: any[]): string[] {
  return collectOutlineLeaves(items)
    .filter(({ item }: any) => item.content_mode === AI_CONTENT_MODE)
    .map(({ item }: any) => String(item.id));
}

export function countLeavesByMode(items: any[], counts: Record<string, number> = Object.fromEntries(CONTENT_MODES.map((mode) => [mode, 0]))): Record<string, number> {
  (items || []).forEach((item: any) => {
    if (Array.isArray(item?.children) && item.children.length) {
      countLeavesByMode(item.children, counts);
    } else if (CONTENT_MODES.includes(item?.content_mode)) {
      counts[item.content_mode] += 1;
    }
  });
  return counts;
}

export function collectOutlineStructure(items: any[]): { max_depth: number; parent_count: number; invalid_leaf_content_modes: Array<Record<string, unknown>> } {
  const result = {
    max_depth: 0,
    parent_count: 0,
    invalid_leaf_content_modes: [] as Array<Record<string, unknown>>,
  };
  const visit = (nodes: any[], depth: number) => {
    (nodes || []).forEach((item: any) => {
      result.max_depth = Math.max(result.max_depth, depth);
      const children = Array.isArray(item?.children) ? item.children : [];
      if (children.length) {
        result.parent_count += 1;
        visit(children, depth + 1);
      } else if (!CONTENT_MODES.includes(item?.content_mode)) {
        result.invalid_leaf_content_modes.push({ id: item.id, title: item.title, content_mode: item?.content_mode || '' });
      }
    });
  };
  visit(items, 1);
  return result;
}

function collectNodesAtLevel(item: any, currentDepth: number, targetDepth: number, result: any[] = []): any[] {
  if (!item) return result;
  if (currentDepth === targetDepth) {
    result.push(item);
    return result;
  }
  if (currentDepth < targetDepth) {
    (item.children || []).forEach((child: any) => collectNodesAtLevel(child, currentDepth + 1, targetDepth, result));
  }
  return result;
}

export function collectScoreMappingCoverage(items: any[], scoreDirectoryPlan: any): any {
  const extraTitles = Array.isArray(scoreDirectoryPlan?.extra_titles) ? scoreDirectoryPlan.extra_titles : [];
  const branches = (scoreDirectoryPlan?.branches || []).map((branch: any) => {
    const node = findOutlineNode(items, branch.node_id);
    const expectedTitles = [
      ...(branch.mappings || []).flatMap((mapping: any) => [mapping.target_title, ...(mapping.additional_titles || [])]),
      ...extraTitles.filter((item: any) => item.node_id === branch.node_id).map((item: any) => item.title),
    ].filter(Boolean);
    const uniqueExpectedTitles = [...new Set<string>(expectedTitles)];
    const actualNodes = node ? collectNodesAtLevel(node, 1, branch.score_item_level) : [];
    const actualTitles = actualNodes.map((item: any) => item.title);
    const actualTitleSet = new Set(actualTitles);
    const expectedTitleSet = new Set(uniqueExpectedTitles as string[]);
    return {
      node_id: branch.node_id,
      node_title: node?.title || branch.node_title,
      score_item_level: branch.score_item_level,
      node_found: Boolean(node),
      expected_titles: uniqueExpectedTitles,
      actual_titles: actualTitles,
      missing_titles: uniqueExpectedTitles.filter((title) => !actualTitleSet.has(title)),
      unexpected_titles: actualTitles.filter((title: string) => !expectedTitleSet.has(title)),
      mappings: (branch.mappings || []).map((mapping: any) => {
        const titles = [mapping.target_title, ...(mapping.additional_titles || [])].filter(Boolean);
        return {
          requirement_id: mapping.requirement_id,
          expected_titles: titles,
          matched_titles: titles.filter((title: string) => actualTitleSet.has(title)),
        };
      }),
    };
  });
  return {
    valid: branches.every((branch: any) => (
      branch.node_found
      && branch.missing_titles.length === 0
      && branch.unexpected_titles.length === 0
    )),
    branches,
  };
}

export function buildOutlineReviewContext(input: { outline: any; scoreDirectoryPlan?: any; targetLeafCount: number | null }): any {
  const { outline, scoreDirectoryPlan, targetLeafCount } = input;
  const items = outline?.outline || [];
  const leafCounts = countLeavesByMode(items);
  const structure = collectOutlineStructure(items);
  const acceptableMin = targetLeafCount === null ? null : Math.max(1, targetLeafCount - 2);
  const acceptableMax = targetLeafCount === null ? null : targetLeafCount + 2;
  return {
    leaf_count: {
      target: targetLeafCount,
      current_ai_generate: leafCounts[AI_CONTENT_MODE],
      acceptable_min: acceptableMin,
      acceptable_max: acceptableMax,
      within_acceptable_range: targetLeafCount === null
        ? true
        : leafCounts[AI_CONTENT_MODE] >= (acceptableMin as number) && leafCounts[AI_CONTENT_MODE] <= (acceptableMax as number),
      by_content_mode: leafCounts,
    },
    structure: {
      ...structure,
      valid: structure.max_depth <= 6
        && structure.invalid_leaf_content_modes.length === 0,
    },
    ...(scoreDirectoryPlan ? { score_mapping: collectScoreMappingCoverage(items, scoreDirectoryPlan) } : {}),
  };
}

export function readJson(content: unknown, label: string): any {
  try {
    return JSON.parse(String(content || '').trim());
  } catch (error) {
    throw new Error(`${label}不是合法 JSON：${(error as Error)?.message || String(error)}`);
  }
}

export function createOutputFileRequirements(stage: V2Stage): string {
  const files = STAGE_OUTPUT_FILES[stage];
  const baseRule = '不要自行创建其他位置的副本、改名或删除文件；所有必需文件都必须包含完整、有效且符合 Schema 的纯 JSON（空文件或只在回复中输出 JSON 均不算完成），全部写入并通过校验后才能结束本阶段。';
  if (stage === 'initial-outline' || stage === 'score-planning' || stage === 'leaf_allocation') {
    return `本阶段必需输出文件：${files.join('、')}。程序已在当前工作目录根目录预建了空白目标文件，请直接用 write 写入完整 JSON，无需先调用 ls 或 read 读取这些空目标文件。${stage === 'score-planning' ? '已锁定的目录须保留用户确认的内容和节点 ID。' : ''}${baseRule}`;
  }
  if (stage === 'outline_review') {
    return `本阶段必需文件：${files.join('、')}（其中 ${OUTLINE_REVIEW_FILE} 当前为空白目标文件，直接用 write 写入审核结果，无需先 read；${OUTLINE_OUTPUT_FILE} 已在下文提供完整内容，保留已确认节点 ID，无问题时不重写）。${baseRule}`;
  }
  return `本阶段必需文件：${files.join('、')}（下文已附上最新内容时直接在此基础上用 write 或 edit 写回，超长未附上时先用 read 读取工作区文件；保留已有确认目录的内容和节点 ID，无需先调用 ls 探路）。${baseRule}`;
}

export function appendInlineInputFiles(
  prompt: string,
  requiredFiles: Array<{ path: string; content: string }>,
  optionalFiles: Array<{ path: string; content: string }> = [],
  maxTotalChars = INLINE_STAGE_FILES_MAX_CHARS,
): string {
  const validRequired = requiredFiles.filter((file) => file.content);
  const requiredChars = validRequired.reduce((sum, file) => sum + file.content.length, 0);
  if (!validRequired.length || requiredChars > maxTotalChars) return prompt;
  const selected = [...validRequired];
  let usedChars = requiredChars;
  for (const file of optionalFiles) {
    if (!file.content || usedChars + file.content.length > maxTotalChars) continue;
    selected.push(file);
    usedChars += file.content.length;
  }
  const blocks = selected.map((file) => `【文件开始：${file.path}】\n${file.content}\n【文件结束：${file.path}】`).join('\n\n');
  return `${prompt}\n\n以下文件完整内容已直接附上，请直接阅读使用，无需再用 ls、read 或 bash 重复读取这些已附上的文件：\n${blocks}`;
}

export function createOutputRepairPrompt(request: { kind?: string }, meta: { workflow_stage: V2Stage }): string | null {
  if (request.kind === 'execution') return null;
  const files = STAGE_OUTPUT_FILES[meta.workflow_stage];
  const preserveIds = meta.workflow_stage === 'initial-outline' ? '' : '保留已确认目录的内容和节点 ID；';
  return `本阶段必需文件：${files.join('、')}。请沿用当前工作区已有草稿、材料和用户确认结果，只用 edit 或 write 修复本次提交报告中的问题；${preserveIds}已通过校验的文件保持原样，不要创建副本、改名或删除文件，也不要重复询问已确认事项。所有必需文件都必须包含完整、有效且符合 Schema 的纯 JSON，修复并通过校验后结束本阶段。`;
}

export function normalizeReferenceDocumentIds(storedPlan: Record<string, any> | null | undefined): string[] {
  const ids = storedPlan?.referenceKnowledgeDocumentIds || [];
  return Array.isArray(ids) ? [...new Set<string>(ids.map((id: unknown) => String(id || '').trim()).filter(Boolean))] : [];
}

export function buildKnowledgeFiles(references: Array<{ markdown?: string }>): Array<{ path: string; content: string }> {
  return references
    .map((reference, index) => ({
      path: `参考知识库/参考资料-${index + 1}.md`,
      content: String(reference?.markdown || '').trim(),
    }))
    .filter((file) => file.content);
}

export function createInitialPrompt(taskInstruction: string, input: { noTechnicalScoreMode?: boolean; tenderStructure?: any; sectionHint?: string } = {}): string {
  const { noTechnicalScoreMode = false, tenderStructure = null, sectionHint = '' } = input;
  const goal = noTechnicalScoreMode
    ? '我们的目标是为没有技术评分项的单独装订技术文件准备一级目录。'
    : '我们的目标是为单独装订的技术文件准备一级目录。技术正文的一级目录必须直接对应技术评分大项。';
  const hasBlocks = tenderStructure ? [...tenderStructure.units.values()].some((unit: any) => unit.kind === 'blocks') : false;
  const hasLines = tenderStructure ? tenderStructure.units.has('招标原文（带行号）.md') : false;
  const appendixInstruction = tenderStructure
    ? `8. 招标原文结构已一并提供（${[hasBlocks ? '招标原文结构.txt' : '', hasLines ? '招标原文（带行号）.md' : ''].filter(Boolean).join('、')}）。请在全部技术评分大项之后，核对招标文件的投标文件格式章节是否附有归属于施工组织设计/技术实施部分的工程附表（${ENGINEERING_APPENDIX_RULE}）：若招标文件明确给出了此类工程附表，按原文顺序追加在技术评分大项之后（每个独立附表条目作为一个 content_mode="engineering-appendix" 的叶子节点，并填写对应的 source 原文区间${tenderStructure.multipleSources ? '，含 source 来源路径' : ''}；也可按原文归在一个“工程附表”父节点下）；若招标文件没有工程附表，不要自行添加任何 engineering-appendix 节点。不得加入投标函、授权委托书、资格审查、业绩表、报价清单等商务章节。`
    : '8. 不得加入投标函、授权委托书、资格审查、业绩表、报价清单等商务章节。';
  const modeRequirements = noTechnicalScoreMode
    ? `5. 本模式只生成技术文件独立分册：技术正文的一级目录必须是适合展开技术正文的专业主题，content_mode 必须为 ai-generate。
6. 招标文件已确认没有可用的技术评分项。优先采用已有资料中的明确要求；资料没有给出目录结构时，根据项目类型和专业经验补充通用、合理的技术方案主题，但不得编造具体项目事实、参数、业绩或承诺。
7. 技术正文不得创建“技术方案”“项目管理方案”“监理大纲”“施工组织设计”“技术标”等外层总目录。
${appendixInstruction}`
    : `5. 本模式只生成技术文件独立分册：技术正文部分只能保留适合展开技术正文的评分大项，content_mode 必须为 ai-generate。
6. 每个技术正文一级目录直接对应一个技术评分大项，并保持评分大项的原顺序和正式表述；不得创建“技术方案”“项目管理方案”“监理大纲”“施工组织设计”“技术标”等外层总目录。
7. 结构示例：{"outline":[{"id":null,"title":"评分大项一","description":"评分大项一的技术响应范围","content_mode":"ai-generate"},{"id":null,"title":"评分大项二","description":"评分大项二的技术响应范围","content_mode":"ai-generate"}]}。
${appendixInstruction}`;
  return `请只在当前工作目录内工作。
${createOutputFileRequirements('initial-outline')}

任务：
${goal}${sectionHint ? `\n${sectionHint}` : ''}
${taskInstruction}

请生成一级目录 JSON，并将结果写入 ${OUTLINE_OUTPUT_FILE}。

字段要求：
1. 顶层必须是对象，唯一字段 outline 是一级目录数组；技术正文节点此阶段不要生成 children。
2. 所有新节点 id 填 null，程序接收后分配唯一 ID。数组顺序表示目录顺序；number 由程序计算，不要用编号充当 ID。
3. title 必须是可直接用于投标文件目录的正式标题，去掉“附件1”“附表一”“第一章”等编号前缀。
4. description 是目录说明。
${modeRequirements}
9. ${OUTLINE_OUTPUT_FILE} 必须是纯 JSON，不包含 Markdown 代码块或解释文字。
10. 程序已为 ${OUTLINE_OUTPUT_FILE} 预置 Schema，可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验，不通过会退回问题清单继续修复。`;
}

export function createNoTechnicalScoreChildrenPrompt(input: { targetLeafCount: number | null; standaloneTechnical: boolean; originalOnly?: boolean }): string {
  const { targetLeafCount, standaloneTechnical, originalOnly = false } = input;
  const leafInstruction = targetLeafCount === null
    ? '本次未设置总字数目标，请根据项目复杂度自主确定合理的“通用AI生成”叶子节点数量。'
    : `最终完整目录合计应有约 ${targetLeafCount} 个 content_mode=ai-generate 的叶子节点。`;
  const scopeInstruction = standaloneTechnical
    ? '只扩展 content_mode=ai-generate 的技术正文一级目录；若目录末尾已提取了 content_mode=engineering-appendix 的工程附表节点，必须原样保留不得扩展或修改。'
    : '只扩展已锁定目录中 content_mode=ai-generate 的叶子节点（可能是一级目录，也可能是父章节下排在工程附表之前的同名正文挂载子叶子）；其他已锁定目录保持原样，不得增加子目录。若挂载节点是父章节下与父章节同名的第 1 个子叶子，直接在该子叶子的 children 下展开技术子目录并保留该子叶子 id 不变，程序定稿后会自动将其平铺到父章节下。';
  return `用户已确认招标文件没有技术评分项，请直接根据确定的无技术评分项规则生成完整目录，不要判断是否存在评分项，也不要创建评分清单或评分映射。
${createOutputFileRequirements('children_generation')}

请阅读 ${OUTLINE_OUTPUT_FILE}、${originalOnly ? '原方案.md' : '响应文件要求.md、项目概述.md，以及存在的原方案.md 和参考知识库目录'}，然后覆盖写回 ${OUTLINE_OUTPUT_FILE}。

要求：
1. ${scopeInstruction}
2. 已锁定目录（含子目录）的数量、顺序、层级、id、title 和 description 必须保持不变；未扩展的已锁定叶子还必须保留原 content_mode 和 rule_basis。
3. ${originalOnly ? ORIGINAL_ONLY_DIRECTORY_RULE : '优先采用资料中的明确要求，并根据项目类型、实施内容和专业逻辑组织技术方案目录；资料不足时可以用专业经验补充通用、合理的章节，但不得编造具体项目事实、参数、业绩或承诺。'}
4. ${leafInstruction}目录质量优先于机械凑数。
5. ${LEAF_CATEGORY_RULE}
6. 目录最多六级，已有节点保留 id，新节点 id 填 null；number 是程序计算的显示编号。AI 扩展的目录尽量避免只有一个子节点的冗余层级。
7. title 只写正式、专业的纯标题，不包含章节编号或 Markdown 标记；避免重复、近义和空泛目录。
8. 程序已为 ${OUTLINE_OUTPUT_FILE} 预置 Schema，可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验，不通过会退回问题清单继续修复。`;
}

export function createLeafAllocationPrompt(): string {
  return `请继续使用当前 Pi Session 已读取的技术评分信息、知识库、原方案和目录规划，为多个技术挂载节点分配“AI生成”叶子数量。
${createOutputFileRequirements('leaf_allocation')}

要求：
1. 直接依据下文已附上的 ${OUTLINE_OUTPUT_FILE}、${TECHNICAL_SCORE_GROUPS_FILE}、${SCORE_DIRECTORY_PLAN_FILE} 和 ${LEAF_ALLOCATION_CONTEXT_FILE}（未附上时再用 read 读取）。
2. 综合各挂载节点负责的评分项数量、评分细项数量、内容复杂度以及已读取的参考资料，合理分配 allocatable_ai_leaf_count。
3. allocations 必须恰好覆盖 context 中 technical_branches 的全部 node_id，每个 node_id 只出现一次。每个挂载节点至少分配 1 个，优先分配 2 个以上；分配 1 个表示该分支只保留一个“AI生成”叶子。node_id 是不会因目录重新编号而变化的内部稳定标识。
4. 所有 leaf_count 之和必须等于 allocatable_ai_leaf_count。
5. 将结果写入 ${LEAF_ALLOCATION_FILE}，保留 context 中的 mode、target_ai_leaf_count、fixed_ai_leaf_count 和 allocatable_ai_leaf_count。
6. 不要修改 ${OUTLINE_OUTPUT_FILE}、${TECHNICAL_SCORE_GROUPS_FILE} 或 ${SCORE_DIRECTORY_PLAN_FILE}。
7. 输出格式为 {"mode":"allocated","target_ai_leaf_count":20,"fixed_ai_leaf_count":1,"allocatable_ai_leaf_count":19,"allocations":[{"node_id":"从当前目录复制挂载节点ID","leaf_count":10},{"node_id":"另一挂载节点ID","leaf_count":9}]}。
8. 程序已为 ${LEAF_ALLOCATION_FILE} 预置 Schema，可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验，不通过会退回问题清单继续修复。`;
}

export function createScorePlanningPrompt(input: { standaloneTechnical?: boolean } = {}): string {
  const { standaloneTechnical = false } = input;
  const placementInstruction = standaloneTechnical
    ? `4. 当前采用“技术文件独立成册”：${OUTLINE_OUTPUT_FILE} 中每个 content_mode=ai-generate 的一级根节点对应一个技术评分大项，也就是技术方案的挂载节点（若目录末尾存在 content_mode=engineering-appendix 的工程附表节点或其父节点，它们是独立锁定的工程附表，不作为评分挂载节点，保持原样即可）。为每个 ai-generate 根节点建立一个 branch，score_item_level 固定为 1，mappings 只填写与该根标题对应的评分大项，target_title 必须与 node_title 完全一致；不得再创建“技术方案”“项目管理方案”“监理大纲”“施工组织设计”“技术标”等外层分支。
5. ai-generate 一级根节点与评分大项默认严格一一对应；发现缺失、重复、合并或顺序不一致时，必须作为一级目录调整向用户说明并取得批准。detail_points 只用于后续生成根节点以下的目录。`
    : `4. 判断技术方案挂载在哪些已锁定的叶子节点上（可能是一级目录，也可能是父章节下排在工程附表之前的同名 content_mode=ai-generate 正文挂载子叶子），以及每个分支内评分项对应节点应统一处于哪个层级：挂载节点本身为第 1 层，score_item_level=1 表示挂载节点本身就是评分项节点，2 表示评分项节点是挂载节点的直接下级。不同分支可以使用不同层级。只选择 content_mode=ai-generate 的叶子作为技术挂载节点；${CONTENT_MODES.filter((mode) => mode !== AI_CONTENT_MODE).join('、')} 是专项或模版叶子，不得作为技术方案分支展开。若挂载节点是父章节下与父章节同名的第 1 个 ai-generate 子叶子，直接选择该子叶子的 id 作为挂载 node_id、score_item_level 设为 2（程序在定稿后会自动将其展开的子目录平铺到父章节下、排在工程附表之前）。
5. 默认每个评分项对应一个独立同层级节点，节点标题与评分大项基本一一对应；detail_points 用于后续生成更下级目录。`;
  const planExample = standaloneTechnical
    ? `{"branches":[{"node_id":"从当前目录复制挂载节点ID","node_title":"评分大项一","score_item_level":1,"mappings":[{"requirement_id":"R1","target_title":"评分大项一"}]}],"extra_titles":[],"allow_root_changes":false}`
    : `{"branches":[{"node_id":"从当前目录复制挂载节点ID","node_title":"挂载节点标题","score_item_level":2,"mappings":[{"requirement_id":"R1","target_title":"评分大项目录标题","additional_titles":["经批准拆分出的同级标题"],"adjustment_note":"用户批准的调整说明"}]}],"extra_titles":[{"node_id":"从当前目录复制挂载节点ID","title":"经批准增加的同层级标题","reason":"增加原因"}],"allow_root_changes":false}`;
  return `一级目录已按当前成册范围自动提取并锁定，${OUTLINE_OUTPUT_FILE} 已由程序整理并编号。工作区也已加入技术评分信息和用户选择的参考资料。
${createOutputFileRequirements('score-planning')}

请完成技术评分项结构化和目录规划：
1. 直接依据下文已附上的 ${OUTLINE_OUTPUT_FILE}、技术评分信息.md 等材料（工作区若存在未附上的原方案.md 或参考知识库目录时，再按需用 read 读取）。
2. 程序已确认本任务存在技术评分项。只从技术评分信息.md 的“技术评分项”中提取适合在技术方案中一一响应、展开编写的评分大项。“技术评分要求”只能作为评分标准、扣分规则和编写约束，不得提取为评分项。
3. 将评分大项写入 ${TECHNICAL_SCORE_GROUPS_FILE}，完整结构为 {"groups":[{"requirement_id":"R1","title":"评分大项","description":"关注内容","detail_points":["关键评分细项"]}]}。根对象只能包含 groups；保持原顺序、专业术语和关键评分细项，requirement_id 使用连续的 R1、R2 格式。
${placementInstruction}
6. 只有以下偏离需要用户批准：合并或拆分评分项、遗漏评分项对应节点、增加评分项中不存在的同层级大项、改变分支评分项目标层级，以及新增、删除、合并或调整已锁定的一级目录。普通标题规范化和评分项下级目录扩展不需要询问。
7. 存在至少一个有效评分项时，无论是否存在偏离，都必须调用一次 ask-user 让用户确认。没有偏离时，question 只说明你分析得出的技术方案所在目录和评分项所在层级，最多使用两句话且不要使用列表；存在偏离时，只补充实际需要用户批准的偏离及影响，存在多个实际确认事项时才使用简单 Markdown 分行列出。question、选项名称和选项说明不得复述、概括或改写本任务 Prompt 中的要求，只呈现你分析后确实需要用户确认的结论或不确定事项。第一项给出推荐方案；另提供一个名为“调整目录安排”等明确业务名称的选项并设置 custom=true，让用户说明希望调整的位置或层级，其他选项均设置 custom=false。
8. 根据用户回答写入 ${SCORE_DIRECTORY_PLAN_FILE}。完整字段层级示例：${planExample}。branches 中 node_id 必须复制当前 ${OUTLINE_OUTPUT_FILE} 中对应挂载节点（叶子节点）的 id，node_title 填其标题；统一填写 score_item_level，并让每个 requirement_id 在 mappings 中恰好出现一次。后续重排或改名目录时，node_id 保持不变；不得填写显示编号或自行编造 ID。经用户批准新增一级目录时，该分支 node_id 填 null，node_title 与 ${OUTLINE_OUTPUT_FILE} 中新增目录的标题完全一致，程序在本阶段结束后分配 ID 并回填。默认一一对应；经用户批准合并时，多个 mapping 可以使用相同 target_title；经用户批准拆分时才填写 mapping.additional_titles；合并或拆分时才填写 adjustment_note。extra_titles 必须位于根对象，经批准增加同层级大项时才写入条目，否则使用空数组。
9. 默认锁定一级目录，allow_root_changes=false；只有用户明确批准一级目录调整时才设为 true。用户批准新增一级目录时，须在本阶段把新增目录写入 ${OUTLINE_OUTPUT_FILE}。
10. 程序已为 ${TECHNICAL_SCORE_GROUPS_FILE} 和 ${SCORE_DIRECTORY_PLAN_FILE} 预置 Schema。可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验两份文件及其与已锁定目录的对应关系，不通过会退回问题清单继续修复。如果现有材料无法在不编造评分项的情况下通过校验，调用 report-failure。
11. 此阶段对 ${OUTLINE_OUTPUT_FILE} 只允许插入经用户批准新增的一级目录：id 填 null，content_mode 为 ai-generate，不包含 children，标题不得与其他一级目录重复；已锁定目录（含子目录）的 id、title、description、content_mode、rule_basis、层级和相对顺序保持不变。删除、合并、改名、排序等其他已批准的一级目录调整留到生成完整目录时执行。不要删除、清空或重命名任何任务文件。`;
}

export function createChildrenPrompt(input: {
  hasOriginalPlan: boolean;
  originalOnly: boolean;
  targetLeafCount: number | null;
  allowRootChanges: boolean;
  standaloneTechnical: boolean;
}): string {
  const { hasOriginalPlan, originalOnly, targetLeafCount, allowRootChanges, standaloneTechnical } = input;
  const branchInstruction = !hasOriginalPlan
    ? '没有原方案时，以技术评分信息.md 为主要依据生成目录。'
    : originalOnly
      ? '已选择仅使用原方案目录：以原方案.md 为主建立规划层级及以下目录，再用技术评分信息.md 补充原方案语义上确实缺失的技术要求，意思相近的内容不要重复添加。'
      : '已提供原方案且允许 AI 补充：以技术评分信息.md 为主，在评分项目录规划指定的层级覆盖关键大项，原方案.md 用于辅助生成更下级目录。';
  const leafInstruction = targetLeafCount === null
    ? '本次未设置总字数目标，请根据材料复杂度自主确定合理的“通用AI生成”叶子节点数量。'
    : `严格参考 ${LEAF_ALLOCATION_FILE} 中的分配，使最终完整目录合计约有 ${targetLeafCount} 个 content_mode=ai-generate 的叶子节点。`;
  const rootInstruction = allowRootChanges
    ? `用户已批准 ${SCORE_DIRECTORY_PLAN_FILE} 中记录的一级目录调整，只能按该规划进行必要修改并重新编号。上一阶段新增的一级目录已写入当前目录并分配 id，保留其 id，不要重复新增；任何 engineering-appendix 工程附表节点必须原样保留。`
    : '已锁定目录（含子目录）的数量、顺序、层级、id、title 和 description 必须保持不变；未扩展为父节点的已锁定叶子（含所有 engineering-appendix 工程附表叶子）必须原样保留其 content_mode 和 rule_basis。若挂载节点是父章节下与父章节同名的第 1 个子叶子，直接保留该子叶子 id 并在其 children 下展开评分项子目录，程序在定稿后会自动将其平铺到父章节下。';
  const mappingInstruction = standaloneTechnical
    ? '每个 branch 的 score_item_level=1，现有技术正文一级根节点本身就是评分项映射节点。不得在根节点下面再次生成同名评分项；只根据 detail_points、招标要求和专业逻辑生成其二级及以下目录。'
    : '每个 branch 的 mappings 必须在该分支的 score_item_level 层级生成对应节点（挂载节点本身为第 1 层）。';
  const standaloneLeafInstruction = standaloneTechnical
    ? 'leaf_count=1 表示保留对应一级目录本身作为叶子，不得为其生成 children；leaf_count>=2 时才向下展开。'
    : '';
  const outlineExample = standaloneTechnical
    ? `{"outline":[{"id":"已有根节点ID","title":"评分大项一","description":"评分大项说明","children":[{"id":null,"title":"响应内容一","description":"具体响应内容","content_mode":"ai-generate"},{"id":null,"title":"响应内容二","description":"具体响应内容","content_mode":"ai-generate"}]}]}`
    : `{"outline":[{"id":"已锁定节点ID","title":"已锁定的模板填写目录","description":"目录说明","content_mode":"template-fill"},{"id":"已锁定挂载节点ID","title":"施工组织设计","description":"挂载节点说明","children":[{"id":null,"title":"评分大项","description":"评分大项说明","children":[{"id":null,"title":"具体方案一","description":"具体方案说明","content_mode":"ai-generate"},{"id":null,"title":"具体方案二","description":"具体方案说明","content_mode":"ai-generate"}]},{"id":null,"title":"另一评分大项","description":"评分大项说明","content_mode":"ai-generate"}]}]}`;
  return `请继续使用当前上下文，为 ${OUTLINE_OUTPUT_FILE} 生成完整目录。生成方式和处理顺序由你自主决定，但必须严格遵循评分项目录规划。
${createOutputFileRequirements('children_generation')}

要求：
1. ${branchInstruction}
2. 以 ${TECHNICAL_SCORE_GROUPS_FILE} 为技术评分项权威清单，以 ${SCORE_DIRECTORY_PLAN_FILE} 为评分项与目录位置的权威规划。
3. ${mappingInstruction} 规划的 node_id 对应挂载节点 id，节点本身不增加 node_id 字段；已有节点 id 不得随排序、改名或层级变化而改变。默认每个评分项形成一个独立节点；多个 mapping 使用相同 target_title 表示用户已批准合并，additional_titles 表示用户已批准将该评分项拆成多个同级节点。
4. mappings 中的 target_title 是评分项对应节点标题，必须基本保持评分大项的专业表述；detail_points 主要用于生成其下级目录。
5. extra_titles 是用户已批准增加的同层级大项；除此之外不得自行增加技术评分项中不存在的同层级标题。
6. “技术评分要求”只能作为评分标准、扣分口径、判定规则和目录说明约束，不能生成独立评分项节点。
7. ${rootInstruction}
8. 不是挂载节点的已锁定目录保持原样，不得增加子目录。
9. 如果存在参考知识库或原方案，只能用于完善评分项对应节点的下级结构，不得改变评分项映射或引入未经批准的同层级大项。
10. ${leafInstruction}${LEAF_ALLOCATION_FILE} 中 allocations 使用 node_id 指向技术分支挂载节点的稳定 ID。${standaloneLeafInstruction}评分项完整对应和目录质量优先于数量目标。
11. ${LEAF_CATEGORY_RULE}
12. AI 扩展的目录尽量避免只有一个子节点的冗余层级。
13. 目录层级可变，但最多六级。已有节点必须原样保留 id，新节点 id 填 null；数组顺序决定排序，number 由程序计算，不得把编号填入 id。
14. title 只写纯标题，不包含章节编号或 Markdown 标记。
15. ${OUTLINE_OUTPUT_FILE} 的完整结构示例：${outlineExample}。示例中的 null 仅表示新节点；已有节点必须从当前目录复制原 id，不能照抄示例。实际层级与标题按任务材料生成。
16. 程序已为 ${OUTLINE_OUTPUT_FILE} 预置 Schema。可使用 write 覆盖写回或 edit 修改该文件，内容较多时可分多次写入：首次用 write，之后用 edit 补充。可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验，不通过会退回问题清单继续修复。`;
}

export function createLeafAdjustmentPrompt(
  targetLeafCount: number,
  actualLeafCount: number,
  input: { noTechnicalScoreMode?: boolean; originalOnly?: boolean } = {},
): string {
  const { noTechnicalScoreMode = false, originalOnly = false } = input;
  const adjustmentBoundary = noTechnicalScoreMode
    ? `2. 用户已确认采用无技术评分项模式。选择调整时，只能根据现有资料和专业逻辑调整技术目录，不得编造具体项目事实、参数、业绩或承诺。
3. 只通过合理调整 ai-generate 叶子的目录结构满足数量目标，不得为了凑数把 ${CONTENT_MODES.filter((mode) => mode !== AI_CONTENT_MODE).join('、')} 改成 ai-generate，也不得改变非 ai-generate 叶子的分类。
4. 调整后仍须保持完整根结构 {"outline":[一级目录节点]}，已有节点必须保留 id，新节点 id 填 null，number 由程序计算；已锁定的其他目录（含子目录）不得修改，只能调整 AI 生成挂载节点下面的目录；父节点只含 children，不含 content_mode，叶子节点只含 content_mode，不含 children。`
    : `2. 用户选择“允许 Agent 自行调整”或“自定义需求”时，必须继续遵循 ${SCORE_DIRECTORY_PLAN_FILE}：不得删除、移动或改变评分项对应节点的目标层级，不得新增未经批准的同层级大项；优先调整评分项节点下面的更深层目录。
3. 只通过合理调整 ai-generate 叶子的目录结构满足数量目标，不得为了凑数把 ${CONTENT_MODES.filter((mode) => mode !== AI_CONTENT_MODE).join('、')} 改成 ai-generate，也不得改变非 ai-generate 叶子的分类。
4. 调整后仍须保持完整根结构 {"outline":[一级目录节点]}，已有节点必须保留 id，新节点 id 填 null，number 由程序计算；技术挂载节点的 id 必须与 ${SCORE_DIRECTORY_PLAN_FILE} 中对应的 node_id 一致，不能因增删、移动或重新编号而改变；已锁定的其他目录不得修改；父节点只含 children，不含 content_mode，叶子节点只含 content_mode，不含 children。`;
  return `程序计算当前完整目录共有 ${actualLeafCount} 个“通用AI生成”叶子节点，目标是 ${targetLeafCount} 个。
${createOutputFileRequirements('leaf_adjustment')}

请先调用一次 ask-user，说明目标数、当前数、差距及目录质量影响，只能按以下顺序提供三个固定选项，不得改名、增删或调整顺序：
1. “接受当前结果”，custom=false：保持当前目录并进入最终审核。
2. “允许 Agent 自行调整”，custom=false：由你在不破坏目录质量的前提下合理调整一次。
3. “自定义需求”，custom=true：按用户填写的具体要求调整。

根据本轮 ask-user 回答处理：
1. 用户选择“接受当前结果”时，不要修改 ${OUTLINE_OUTPUT_FILE}。
${adjustmentBoundary}
${noTechnicalScoreMode && originalOnly ? ORIGINAL_ONLY_DIRECTORY_RULE : ''}
5. 不要机械增加重复、空泛或近义目录。程序已为 ${OUTLINE_OUTPUT_FILE} 预置 Schema，可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验，不通过会退回问题清单继续修复。`;
}

/**
 * 用户已在服务端问答中选择“允许调整/自定义需求”后使用：直接调整，不再让 Agent 二次询问。
 */
export function createDirectLeafAdjustmentPrompt(input: {
  targetLeafCount: number;
  actualLeafCount: number;
  noTechnicalScoreMode?: boolean;
  originalOnly?: boolean;
  customAnswer?: string;
}): string {
  const { targetLeafCount, actualLeafCount, noTechnicalScoreMode = false, originalOnly = false, customAnswer = '' } = input;
  const userRequirement = customAnswer
    ? `用户填写了自定义修改要求：${customAnswer}\n必须在不违反下列锁定规则的前提下优先满足该要求。`
    : '用户已允许你在不破坏目录质量的前提下自行调整一次。';
  const planningRule = noTechnicalScoreMode
    ? `2. 用户已确认采用无技术评分项模式：只能根据现有资料和专业逻辑调整技术目录，不得编造具体项目事实、参数、业绩或承诺。`
    : `2. 必须继续遵循 ${SCORE_DIRECTORY_PLAN_FILE}：不得删除、移动或改变评分项对应节点的目标层级，不得新增未经批准的同层级大项；优先调整评分项节点下面的更深层目录。`;
  return `程序计算当前完整目录共有 ${actualLeafCount} 个“通用AI生成”叶子节点，目标是 ${targetLeafCount} 个。
${userRequirement}
${createOutputFileRequirements('leaf_adjustment')}

请直接修改 ${OUTLINE_OUTPUT_FILE}，不要再次调用 ask-user，也不要重新询问用户。修改要求：
1. 只通过合理调整 ai-generate 叶子的目录结构满足数量目标；不得为了凑数把 ${CONTENT_MODES.filter((mode) => mode !== AI_CONTENT_MODE).join('、')} 改成 ai-generate，也不得改变非 ai-generate 叶子的分类。
${planningRule}
3. 调整后仍须保持完整根结构 {"outline":[一级目录节点]}，已有节点必须保留 id，新节点 id 填 null，number 由程序计算；已锁定的其他目录（含子目录）不得修改，只能调整 AI 生成挂载节点下面的目录；父节点只含 children，不含 content_mode，叶子节点只含 content_mode，不含 children。
4. 技术挂载节点的 id 必须与 ${SCORE_DIRECTORY_PLAN_FILE} 中对应的 node_id 一致（无评分模式除外），不能因增删、移动或重新编号而改变。
5. 不要机械增加重复、空泛或近义目录，目录最多六级。${noTechnicalScoreMode && originalOnly ? `\n6. ${ORIGINAL_ONLY_DIRECTORY_RULE}` : ''}
程序已为 ${OUTLINE_OUTPUT_FILE} 预置 Schema，可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验，不通过会退回问题清单继续修复。`;
}

export function createNoTechnicalScoreReviewPrompt(input: {
  targetLeafCount: number | null;
  actualLeafCount: number;
  originalOnly?: boolean;
  inputFiles: Array<{ path: string; content: string }>;
}): string {
  const { targetLeafCount, actualLeafCount, originalOnly = false, inputFiles } = input;
  const leafCountReview = targetLeafCount === null
    ? ''
    : `\n- “通用AI生成”叶子数量：程序计算目标为 ${targetLeafCount} 个，当前为 ${actualLeafCount} 个，可接受范围为 ${Math.max(1, targetLeafCount - 2)} 至 ${targetLeafCount + 2} 个。`;
  return `请对当前无技术评分项模式生成的完整目录执行最终审核，并在用户确认后完成必要修复。
${createOutputFileRequirements('outline_review')}

以下已提供本阶段最新完整材料。${OUTLINE_REVIEW_CONTEXT_FILE} 是宿主程序计算的确定性审核结果，直接采用其中的叶子数量和结构检查。优先使用本次已提供的最新材料和程序计算结果，通常无需重复读取或重新统计。需要确认具体节点、补足上下文或排查结果异常时，可使用 grep、read 或 bash 定位相关部分；已有结果足以判断时直接继续审核。用户已确认招标文件没有技术评分项，不要判断、补造或检查评分项。若父章节下第 1 个子节点为同名正文挂载节点（其同级后方紧跟 engineering-appendix 工程附表），这是约定的挂载结构，程序在定稿后会自动平铺，不要将其判为重复目录。

审核维度：${leafCountReview}
- 重复目录：检查子目录中是否存在重复、近义或含义重叠的节点。
${originalOnly
    ? `- 来源与完整性：根据下附原方案.md，核对目录是否忠实覆盖原方案中的章节。${ORIGINAL_ONLY_DIRECTORY_RULE}不得以缺少通用技术主题为由新增目录。`
    : '- 专业合理性：检查目录是否覆盖项目实施所需的通用技术主题，层级、颗粒度、逻辑顺序、标题和分类是否适合正式投标文件。\n- 事实边界：专业经验只能补充通用目录结构，不得编造具体项目事实、参数、业绩或承诺。'}

审核与修复流程：
1. 必须先完整审核并形成问题清单，不得边审核边修改。
2. 没有问题时不要修改 ${OUTLINE_OUTPUT_FILE}；写入 ${OUTLINE_REVIEW_FILE}，status=passed、issues=[]、user_feedback=""。
3. 仅标题专业化和明显重复子目录合并可静默修复并设置 status=simple_fix；一级目录调整、增加或拆分目录、明显结构重排和叶子数量超出合理范围必须先集中调用一次 ask-user。
4. 用户要求修改时设置 status=user_feedback；用户要求保留现状时不修改目录并设置 status=user_refuse。修改完成后不得再次询问。
5. 已锁定的非挂载目录（含工程附表和商务子目录）的数量、顺序、层级、标题和描述不得修改。所有叶子保留合法 content_mode，父节点不含 content_mode，目录最多六级，id 与实际父子位置一致。
6. issues 的 category 只能使用 leaf-count、duplicate-directory 或 professional-structure。最终将完整问题清单和处理结果写入 ${OUTLINE_REVIEW_FILE}。
7. 程序已为 ${OUTLINE_OUTPUT_FILE} 和 ${OUTLINE_REVIEW_FILE} 预置 Schema，可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验两份文件，不通过会退回问题清单继续修复。未修改 ${OUTLINE_OUTPUT_FILE} 时不要为了校验而重写目录。

本阶段输入材料：
${inputFiles.map((file) => `【文件开始：${file.path}】\n${file.content}\n【文件结束：${file.path}】`).join('\n\n')}`;
}

export function createOutlineReviewPrompt(input: {
  targetLeafCount: number | null;
  actualLeafCount: number;
  allowRootChanges: boolean;
  inputFiles: Array<{ path: string; content: string }>;
}): string {
  const { targetLeafCount, actualLeafCount, allowRootChanges, inputFiles } = input;
  const leafCountReview = targetLeafCount === null
    ? ''
    : `\n- “通用AI生成”叶子数量：程序计算目标为 ${targetLeafCount} 个，当前为 ${actualLeafCount} 个，可接受范围为 ${Math.max(1, targetLeafCount - 2)} 至 ${targetLeafCount + 2} 个。只统计 content_mode=ai-generate 的最终叶子节点；修复后仍须保持在此范围内。`;
  const rootRequirement = allowRootChanges
    ? `一级目录只能保持用户已批准的 ${SCORE_DIRECTORY_PLAN_FILE} 规划，不得提出规划之外的新调整。`
    : '已锁定的目录（含子目录及工程附表）的数量、顺序、层级、标题和描述不得修改，只能调整技术挂载节点下面的目录。';
  return `请对当前完整目录执行最终审核，并在用户确认后完成必要修复。
${createOutputFileRequirements('outline_review')}

以下已提供 ${OUTLINE_REVIEW_CONTEXT_FILE}、${OUTLINE_OUTPUT_FILE}、技术评分信息.md 和 ${SCORE_DIRECTORY_PLAN_FILE} 在本阶段开始时的最新完整内容。后续修改文件后，以修改后的内容为准。${OUTLINE_REVIEW_CONTEXT_FILE} 是宿主程序计算的确定性审核结果，叶子数量、分类数量、最大层级、父节点数量和评分节点机械映射均直接采用其中结果；你只负责评分语义覆盖、近义重复和专业合理性审核。若父章节下第 1 个子节点为同名正文挂载节点（其同级后方紧跟 engineering-appendix 工程附表），这是约定的挂载结构，程序在定稿后会自动平铺，不要将其判为重复目录或冗余层级。优先使用本次已提供的最新材料和程序计算结果，通常无需重复读取或重新统计。需要确认具体节点、补足上下文或排查结果异常时，可使用 grep、read 或 bash 定位相关部分；已有结果足以判断时直接继续审核。

审核维度：${leafCountReview}
- 评分覆盖：直接以技术评分信息.md 为原始依据，逐项检查其中适合技术方案响应的评分大项是否被目录准确覆盖；结构化评分项和目录规划用于核对已确认的映射，但不能掩盖原始评分信息中的遗漏。
- 重复目录：检查全部子目录中是否存在重复、近义、含义重叠或仅换一种说法的节点；不同专业分支下确有独立含义的同名标题不应机械判重。
- 专业合理性：评估目录层级、颗粒度、逻辑顺序、标题表达、节点归属以及叶子分类是否适合正式投标文件。

审核与修复流程：
1. 必须先完整审核并形成问题清单，不得边审核边修改。
2. 如果没有问题，不要修改 ${OUTLINE_OUTPUT_FILE}；写入 ${OUTLINE_REVIEW_FILE}，status=passed、issues=[]、user_feedback=""，summary 说明通过原因。
3. 如果发现问题，先为每个问题记录 category、problem、推荐 repair 和 confirmation_required，不得提前修改目录。
4. 只有以下问题可设 confirmation_required=false：标题或说明的专业化优化；不涉及评分项映射节点、目标层级和一级目录的明显重复或近义子目录合并。评分覆盖缺失、叶子数量超出合理范围、评分项目标层级调整、一级目录调整、增加或拆分目录、跨分支移动以及明显结构重排均必须设为 true。
5. 如果全部问题都不需要确认，可以直接执行文案优化或轻微去重，不得调用 ask-user；完成后设置 status=simple_fix、user_feedback=""。静默修复不得改变评分项映射、评分项目标层级和一级目录，且不得使 AI 生成叶子数量超出程序给出的合理范围。
6. 只要存在一个 confirmation_required=true 的问题，本轮所有问题都不得提前修改。集中调用一次 ask-user，question 使用多行文本完整列出问题及推荐修复方案；提供 2 至 5 个互斥选项，第一项是推荐修复方案，并提供保留当前目录的选项；另提供一个名为“调整修复方案”等明确业务名称的选项并设置 custom=true，让用户说明具体修改要求，其他选项均设置 custom=false。custom=true 的选项最多只能有一个。
7. 根据 ask-user 返回的 answer 执行最终处理：用户要求全部或部分修改时更新 ${OUTLINE_OUTPUT_FILE} 并设置 status=user_feedback；用户明确拒绝修改或要求保留现状时不得修改目录并设置 status=user_refuse。将 answer 原文完整写入 user_feedback，修改完成后不得再次询问用户。
8. ${rootRequirement}
9. 修复必须继续遵守 ${SCORE_DIRECTORY_PLAN_FILE} 中用户确认的评分项映射、目标层级和一级目录调整边界。补回遗漏映射、合并重复目录或优化层级时，不得引入未经用户批准的评分大项规划变更。
10. 技术挂载节点的 id 必须与 ${SCORE_DIRECTORY_PLAN_FILE} 中对应的 node_id 一致；调整目录顺序或编号时不得修改节点 id。结构事实以 ${OUTLINE_REVIEW_CONTEXT_FILE} 为准；如果其中确定性检查不通过，直接依据列出的节点和缺失项形成问题并修复，不要重新统计。任何语义修复仍必须保证叶子保留合法 content_mode、父节点不包含 content_mode 且目录最多六级。
11. 最终将完整问题清单和处理结果写入 ${OUTLINE_REVIEW_FILE}。无问题时完整格式为 {"status":"passed","issues":[],"user_feedback":"","summary":"审核通过原因"}；有问题时完整格式为 {"status":"user_feedback","issues":[{"category":"score-coverage","problem":"问题说明","repair":"修复方案","confirmation_required":true}],"user_feedback":"用户回答原文","summary":"处理结果"}。category 只能是 leaf-count、score-coverage、duplicate-directory、professional-structure；status 按本流程选择 passed、simple_fix、user_feedback 或 user_refuse。
12. 程序已为 ${OUTLINE_OUTPUT_FILE} 和 ${OUTLINE_REVIEW_FILE} 预置 Schema，可用 json-validation 自查，只传 file_path；本阶段结束后程序统一校验两份文件，不通过会退回问题清单继续修复。未修改 ${OUTLINE_OUTPUT_FILE} 时不要为了校验而重写目录。

本阶段输入材料：
${inputFiles.map((file) => `【文件开始：${file.path}】\n${file.content}\n【文件结束：${file.path}】`).join('\n\n')}`;
}

export function isMissingTechnicalScoreItems(content: unknown): boolean {
  const text = String(content || '').trim();
  if (text === '未提取到') return true;
  const section = text.match(/^##[\t ]+技术评分项[\t ]*\r?\n([\s\S]*?)(?=^#{1,2}[\t ]|$(?![\s\S]))/m);
  return section?.[1].trim() === '没有提及';
}

export {
  validateOutlineSchema,
  validateStandaloneTechInitialSchema,
  validateFormatOutlineSchema,
  validateTechnicalScoreGroupsSchema,
  validateScoreDirectoryPlanSchema,
  validateOutlineReviewSchema,
  validateLeafAllocationSchema,
  validateScorePlanningOutline,
  collectConfirmedOutlineIssues,
  synchronizeScoreDirectoryPlan,
  collectInPlaceBodyAnchorIds,
  flattenInPlaceBodyAnchors,
  collectNodesAtLevel,
  isSameConfirmedTree,
};
