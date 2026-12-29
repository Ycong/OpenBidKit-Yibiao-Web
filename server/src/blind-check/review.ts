// 暗标 AI 复核与修复的数据协议（移植自桌面 blindCheckReview.cjs）：
// 输出 JSON 结构校验、候选判定/条款引用覆盖校验、最终问题清单合并、修复范围与逐条对账。
import Ajv from 'ajv';
import type {
  BlindCheckAiIssue,
  BlindCheckCategory,
  BlindCheckClause,
  BlindCheckDisposition,
  BlindCheckDumpImage,
  BlindCheckFindingGroup,
  BlindCheckFixEdit,
  BlindCheckFixItem,
  BlindCheckIssue,
  BlindCheckOpenItem,
  BlindCheckOccurrence,
  BlindCheckResultState,
  BlindCheckReview,
  BlindCheckReviewState,
  BlindCheckSeverity,
  BlindCheckSummary,
} from './types';

export const REVIEW_OUTPUT_FILE = '复核结果.json';
export const DISPOSITION_OUTPUT_FILE = '处理结果.json';
export const CATEGORIES = ['privacy', 'structure', 'page', 'paragraph', 'font', 'text', 'table', 'consistency', 'image'] as const;
export const SEVERITIES = ['high', 'medium', 'low'] as const;
const CLAUSE_STATUSES = ['pass', 'fail', 'unknown'] as const;
const VERDICTS = ['problem', 'not_problem', 'uncertain'] as const;
const COVERAGE_WINDOW = 6;
const MAX_PENDING_SAMPLES = 6;
const MAX_OPEN_LOCATIONS = 30;
const IMAGE_PART_LABELS: Record<string, string> = { alt: '（图片名称或替代文字）', content: '（图片画面）' };

export interface ReviewValidationIssue {
  severity: 'blocking' | 'quality';
  message: string;
  file?: string;
  path?: string;
}

export interface ReviewValidationResult {
  value: BlindCheckReview | null;
  issues: ReviewValidationIssue[];
}

export interface ReviewContext {
  groups: BlindCheckFindingGroup[];
  paragraphs: Map<string, string>;
  imageIds: Set<string>;
  referenceText: string;
  hasTender: boolean;
  manualItems?: string[];
}

const shortText = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });

export const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'clauses', 'candidates', 'issues'],
  properties: {
    summary: shortText(400),
    clauses: {
      type: 'array',
      maxItems: 80,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'requirement', 'basis', 'status', 'explanation', 'issues'],
        properties: {
          id: { type: 'string', pattern: '^c[0-9]+$' },
          requirement: shortText(120),
          basis: shortText(300),
          status: { enum: [...CLAUSE_STATUSES] },
          explanation: shortText(400),
          issues: { type: 'array', maxItems: 40, items: { type: 'string', minLength: 1 } },
        },
      },
    },
    candidates: {
      type: 'array',
      maxItems: 2000,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'verdict', 'reason'],
        properties: {
          id: { type: 'string', pattern: '^g[0-9]+(#[0-9]+)?$' },
          verdict: { enum: [...VERDICTS] },
          reason: shortText(300),
        },
      },
    },
    issues: {
      type: 'array',
      maxItems: 100,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'severity', 'category', 'basis', 'detail', 'suggestion', 'locations'],
        properties: {
          id: { type: 'string', pattern: '^a[0-9]+$' },
          title: shortText(80),
          severity: { enum: [...SEVERITIES] },
          category: { enum: [...CATEGORIES] },
          basis: shortText(300),
          detail: shortText(400),
          suggestion: shortText(300),
          locations: {
            type: 'array',
            maxItems: 30,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['target', 'text'],
              properties: {
                target: { type: 'string', minLength: 1, maxLength: 40 },
                text: { type: 'string', maxLength: 300 },
                image_part: { enum: ['alt', 'content'] },
              },
            },
          },
        },
      },
    },
  },
} as const;

export const DISPOSITION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'items', 'clauses'],
  properties: {
    summary: shortText(400),
    items: {
      type: 'array',
      maxItems: 500,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'action', 'reason', 'suggestion'],
        properties: {
          id: { type: 'string', pattern: '^(g|a)[0-9]+$' },
          action: { enum: ['fixed', 'manual'] },
          reason: { type: 'string', maxLength: 300 },
          suggestion: { type: 'string', maxLength: 300 },
        },
      },
    },
    clauses: {
      type: 'array',
      maxItems: 80,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'status', 'explanation'],
        properties: {
          id: { type: 'string', pattern: '^c[0-9]+$' },
          status: { enum: [...CLAUSE_STATUSES] },
          explanation: shortText(400),
        },
      },
    },
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: true });
const validateReviewSchema = ajv.compile(REVIEW_SCHEMA as unknown as object);
const validateDispositionSchema = ajv.compile(DISPOSITION_SCHEMA as unknown as object);

export function normalizeForMatch(value: unknown): string {
  return String(value || '').replace(/．/g, '.').replace(/[\s\u3000，,。、；;：:（）()“”"'‘’《》<>【】[\]—\-_·…!！?？/]/g, '');
}

/** 依据是否能在原文找到：去掉空白和标点后做子串比对；省略号拼接的任一段（不少于 3 字）能找到即算。 */
export function verifyEvidence(evidence: string, normalizedReference: string): boolean {
  const pieces = String(evidence || '').split(/…+|\.{3,}|；|;/).map(normalizeForMatch).filter((item) => item.length >= 3);
  return pieces.some((piece) => normalizedReference.includes(piece));
}

const DUMP_ANNOTATION = /〔(?:封面|目录|标题\d+|段前分页|空段|文本框内|分页符|分节符|域：[^〕]*|文本框：[^〕]*|img\d+(?:、img\d+)*)〕/g;

/** 标书结构导出按段落编号拆成 Map：编号 -> 标书原文（去掉程序标注）。 */
export function parseDumpParagraphs(dumpText: string): Map<string, string> {
  const paragraphs = new Map<string, string>();
  for (const line of String(dumpText || '').split(/\r?\n/)) {
    const match = line.match(/^\[([a-z]+\.?[0-9][0-9a-z.]*)\] (.*)$/);
    if (match && !match[1].startsWith('img')) paragraphs.set(match[1], match[2].replace(DUMP_ANNOTATION, '').trim());
  }
  return paragraphs;
}

function blocking(message: string, extra: Partial<ReviewValidationIssue> = {}): ReviewValidationIssue {
  return { severity: 'blocking', message, ...extra };
}

function quality(message: string): ReviewValidationIssue {
  return { severity: 'quality', message };
}

function parseJsonObject(text: string): { value: Record<string, unknown> | null; issues: ReviewValidationIssue[] } {
  const raw = String(text || '').trim();
  if (!raw) return { value: null, issues: [blocking(`${REVIEW_OUTPUT_FILE} 未生成或内容为空，请写入完整 JSON`, { file: REVIEW_OUTPUT_FILE })] };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { value: null, issues: [blocking(`${REVIEW_OUTPUT_FILE} 顶层必须是 JSON 对象`, { file: REVIEW_OUTPUT_FILE })] };
    }
    return { value: parsed as Record<string, unknown>, issues: [] };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { value: null, issues: [blocking(`${REVIEW_OUTPUT_FILE} 不是合法 JSON：${error.message}`, { file: REVIEW_OUTPUT_FILE })] };
  }
}

function schemaIssues(value: unknown): ReviewValidationIssue[] {
  if (validateReviewSchema(value)) return [];
  return (validateReviewSchema.errors || []).slice(0, 20).map((item) =>
    blocking(`${REVIEW_OUTPUT_FILE} 结构无效：${item.instancePath || '/'} ${item.message}`, { file: REVIEW_OUTPUT_FILE, path: item.instancePath || '/' }),
  );
}

function checkLocation(location: BlindCheckAiIssue['locations'][number], paragraphs: Map<string, string>, imageIds: Set<string>): string {
  if (imageIds.has(location.target)) {
    if (location.image_part) return '';
    location.image_part = 'content';
    return `图片位置 ${location.target} 没写 image_part，已按图片画面处理；摘录的是名称或替代文字时写 alt`;
  }
  const paragraph = paragraphs.get(location.target);
  if (paragraph === undefined) return `${location.target} 不是标书正文里的段落或图片编号`;
  const wanted = normalizeForMatch(location.text);
  const own = normalizeForMatch(paragraph);
  if (!wanted) return `在 ${location.target} 没有摘录标书原文`;
  if (wanted.length < 2 && wanted !== own) return `在 ${location.target} 的摘录太短，至少 2 个字，或整段引用`;
  if (own.includes(wanted)) return '';
  const elsewhere = [...paragraphs.entries()].filter(([, value]) => normalizeForMatch(value).includes(wanted)).map(([target]) => target);
  if (elsewhere.length === 1) {
    location.target = elsewhere[0];
    return '';
  }
  return elsewhere.length
    ? `摘录的「${location.text.slice(0, 30)}」不在 ${location.target}，在 ${elsewhere.slice(0, 3).join('、')} 等 ${elsewhere.length} 段都有，请写明是哪一段`
    : `摘录的「${location.text.slice(0, 30)}」在 ${location.target} 中找不到（〔〕里的是标注，不是原文），请逐字摘录标书原文`;
}

function uncoveredManualItems(manualItems: string[] | undefined, clauses: BlindCheckClause[]): string[] {
  const covered = clauses.map((clause) => normalizeForMatch(`${clause.basis}${clause.requirement}`));
  return (manualItems || []).filter((item) => {
    const whole = normalizeForMatch(item);
    if (whole.length < COVERAGE_WINDOW) return false;
    for (let start = 0; start + COVERAGE_WINDOW <= whole.length; start += 1) {
      const piece = whole.slice(start, start + COVERAGE_WINDOW);
      if (covered.some((text) => text.includes(piece))) return false;
    }
    return true;
  });
}

function candidateCoverage(groups: BlindCheckFindingGroup[], verdicts: Map<string, unknown>): string[] {
  const missing: string[] = [];
  for (const group of groups) {
    if (!group.candidate) continue;
    if (verdicts.has(group.id || '')) continue;
    const items = group.items || [];
    const uncovered = items.filter((_item, index) => !verdicts.has(`${group.id}#${index}`)).length + Math.max(0, group.count - items.length);
    if (uncovered > 0) missing.push(`${group.id}（${group.message}，${uncovered} 处没有结论）`);
  }
  return missing;
}

/**
 * 检查阶段复核结果提交校验：结构错误、引用不存在的问题编号、候选没有结论会阻塞；
 * 依据/摘录核对不上或人工核对条款没有对应结论只算质量问题，接受但标为未核实。
 */
export function validateReviewOutput(content: string, context: ReviewContext): ReviewValidationResult {
  const parsed = parseJsonObject(content);
  if (!parsed.value) return { value: null, issues: parsed.issues };
  const raw = parsed.value;
  const issues = schemaIssues(raw);
  if (issues.length) return { value: null, issues };

  const review = raw as unknown as {
    summary: string;
    clauses: BlindCheckClause[];
    candidates: Array<{ id: string; verdict: 'problem' | 'not_problem' | 'uncertain'; reason: string }>;
    issues: BlindCheckAiIssue[];
  };
  const groups = context.groups || [];
  const groupIds = new Set(groups.map((group) => group.id || ''));
  const paragraphs = context.paragraphs || new Map();
  const imageIds = context.imageIds || new Set<string>();
  const referenceText = normalizeForMatch(context.referenceText || '');
  const referenceLabel = context.hasTender ? '招标文件' : '格式预设的条款依据';
  const verifyBasis = (basis: string) => !referenceText || verifyEvidence(basis, referenceText);

  const seen = new Set<string>();
  const duplicate = (id: string): boolean => {
    if (seen.has(id)) return true;
    seen.add(id);
    return false;
  };

  const issueIds = new Set<string>();
  for (const item of review.issues) {
    if (duplicate(item.id)) issues.push(blocking(`问题编号 ${item.id} 重复`));
    issueIds.add(item.id);
    if (!verifyBasis(item.basis)) {
      item.basisUnverified = true;
      issues.push(quality(`问题 ${item.id} 的 basis 在${referenceLabel}中找不到，请逐字摘录原文：${item.basis.slice(0, 40)}`));
    }
    for (const location of item.locations) {
      const problem = checkLocation(location, paragraphs, imageIds);
      if (!problem) continue;
      if (!problem.startsWith('图片位置')) location.unverified = true;
      issues.push(quality(`问题 ${item.id}：${problem}`));
    }
  }

  for (const clause of review.clauses) {
    if (duplicate(clause.id)) issues.push(blocking(`条款编号 ${clause.id} 重复`));
    if (!verifyBasis(clause.basis)) {
      clause.basisUnverified = true;
      issues.push(quality(`条款 ${clause.id} 的 basis 在${referenceLabel}中找不到，请逐字摘录原文：${clause.basis.slice(0, 40)}`));
    }
    const unknown = (clause.issues || []).filter((id) => !groupIds.has(id) && !issueIds.has(id));
    if (unknown.length) issues.push(blocking(`条款 ${clause.id} 引用的问题编号不存在：${unknown.join('、')}（程序问题用 g 编号，补充问题用 a 编号）`));
    if (clause.status === 'fail' && (!clause.issues || clause.issues.length === 0)) issues.push(blocking(`条款 ${clause.id} 判为不符合，issues 里要列出对应的程序问题或补充问题编号`));
  }

  for (const item of uncoveredManualItems(context.manualItems, review.clauses)) {
    issues.push(quality(`格式要求里需人工核对的条款「${String(item).slice(0, 60)}」在条款对照里没有对应结论，请补一条（basis 逐字摘录招标原文）`));
  }

  const verdicts = new Map<string, { verdict: 'problem' | 'not_problem' | 'uncertain'; reason: string }>();
  for (const item of review.candidates) {
    const [groupId, index] = item.id.split('#');
    const group = groups.find((entry) => entry.id === groupId);
    if (!group || !group.candidate) {
      issues.push(blocking(`候选判定 ${item.id} 不是候选问题，只能对程序检查结果里 candidate 为 true 的问题下结论`));
      continue;
    }
    if (index !== undefined && Number(index) >= (group.items || []).length) {
      issues.push(blocking(`候选判定 ${item.id} 超出 ${groupId} 的定位条目范围（共 ${(group.items || []).length} 条）`));
      continue;
    }
    if (verdicts.has(item.id)) issues.push(blocking(`候选判定 ${item.id} 重复`));
    verdicts.set(item.id, { verdict: item.verdict, reason: item.reason });
  }
  const missing = candidateCoverage(groups, verdicts);
  if (missing.length) issues.push(blocking(`以下候选问题还没有结论，请逐条或整组判定：${missing.slice(0, 10).join('；')}`));

  if (issues.some((issue) => issue.severity === 'blocking')) return { value: null, issues };
  return {
    value: {
      summary: review.summary,
      clauses: review.clauses,
      verdicts: Object.fromEntries(verdicts),
      issues: review.issues,
      hasTender: context.hasTender,
      tenderName: '',
    },
    issues,
  };
}

function candidateCounts(group: BlindCheckFindingGroup, verdicts?: BlindCheckReview['verdicts']): { problem: number; not_problem: number; uncertain: number } {
  const counts = { problem: 0, not_problem: 0, uncertain: 0 };
  if (!group.candidate || !verdicts) {
    counts.problem = Number(group.count || 0);
    return counts;
  }
  const groupVerdict = verdicts[group.id || '']?.verdict || 'problem';
  const items = group.items || [];
  items.forEach((_item, index) => {
    counts[verdicts[`${group.id}#${index}`]?.verdict || groupVerdict] += 1;
  });
  counts[groupVerdict] += Math.max(0, Number(group.count || 0) - items.length);
  return counts;
}

function itemVerdict(group: BlindCheckFindingGroup, index: number, verdicts?: BlindCheckReview['verdicts']): { verdict: string; reason: string } {
  return verdicts?.[`${group.id}#${index}`] || verdicts?.[group.id || ''] || { verdict: 'problem', reason: '' };
}

function sharedHint(groups: BlindCheckFindingGroup['samples'] | undefined): string {
  const hints = new Set((groups || []).map((sample) => sample.hint).filter(Boolean));
  return hints.size === 1 ? (Array.from(hints)[0] as string) : '';
}

function aiLocationOccurrence(location: BlindCheckAiIssue['locations'][number]): BlindCheckOccurrence {
  return {
    where: `${location.target}${IMAGE_PART_LABELS[location.image_part || ''] || ''}`,
    text: location.text,
    notes: location.unverified ? ['位置未核实：摘录在该段找不到，请人工核对'] : [],
  };
}

/** 最终问题清单：检查结论以复核后的结果为准；没有复核时程序结果就是最终结果，候选也算问题。 */
export function buildIssueList(groups: BlindCheckFindingGroup[], review: BlindCheckReview | null | undefined): BlindCheckIssue[] {
  const verdicts = review?.verdicts;
  const issues: BlindCheckIssue[] = [];
  for (const group of groups || []) {
    const counts = candidateCounts(group, verdicts);
    const count = counts.problem + counts.uncertain;
    if (!count) continue;
    const samples = group.samples || [];
    const hint = sharedHint(samples);
    const occurrences: BlindCheckOccurrence[] = group.candidate && verdicts
      ? (group.items || []).flatMap((item, index) => {
        const verdict = itemVerdict(group, index, verdicts);
        if (verdict.verdict === 'not_problem') return [];
        const note = verdict.verdict === 'uncertain' ? `需人工确认：${verdict.reason}` : verdict.reason;
        return [{ where: item.where, text: item.text, notes: note ? [note] : [] }];
      })
      : samples.map((sample) => ({
        where: sample.where,
        text: sample.text,
        notes: [sample.detail, sample.origin ? `格式来自：${sample.origin}` : '', !hint && sample.hint ? `修改方法：${sample.hint}` : ''].filter(Boolean),
      }));
    issues.push({
      id: group.id || `g${issues.length}`,
      kind: 'rule',
      ruleId: group.ruleId,
      category: group.category as BlindCheckCategory,
      severity: group.severity as BlindCheckSeverity,
      message: group.message,
      count,
      uncertain: counts.uncertain > 0,
      requirements: [],
      explanation: '',
      hint,
      occurrences,
      more: Math.max(0, count - occurrences.length),
    });
  }
  for (const issue of review?.issues || []) {
    issues.push({
      id: issue.id,
      kind: 'ai',
      ruleId: '',
      category: issue.category as BlindCheckCategory,
      severity: issue.severity as BlindCheckSeverity,
      message: issue.title,
      count: Math.max(1, issue.locations.length),
      uncertain: false,
      requirements: [{ text: issue.basis, unverified: Boolean(issue.basisUnverified) }],
      explanation: issue.detail,
      hint: issue.suggestion,
      occurrences: issue.locations.length
        ? issue.locations.map(aiLocationOccurrence)
        : [{ where: '全文', text: '', notes: ['全文性质的问题，不对应具体段落'] }],
      more: 0,
    });
  }
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  for (const clause of review?.clauses || []) {
    if (clause.status === 'pass') continue;
    const requirement = { text: clause.basis, unverified: Boolean(clause.basisUnverified) };
    const linked = (clause.issues || []).map((id) => byId.get(id)).filter((item): item is BlindCheckIssue => Boolean(item));
    for (const issue of linked) {
      if (!issue.requirements.some((item) => item.text === requirement.text)) issue.requirements.push(requirement);
    }
    if (clause.status === 'fail' && linked.length) continue;
    issues.push({
      id: clause.id,
      kind: 'clause',
      ruleId: '',
      category: 'other',
      severity: 'low',
      message: clause.requirement,
      count: 1,
      uncertain: true,
      requirements: [requirement],
      explanation: clause.explanation,
      hint: '',
      occurrences: [],
      more: 0,
    });
  }
  return issues.sort((left, right) => SEVERITIES.indexOf(left.severity as (typeof SEVERITIES)[number]) - SEVERITIES.indexOf(right.severity as (typeof SEVERITIES)[number]));
}

/** 与检查结果对应的复核结论：复核成功且签名一致时才用。 */
export function reviewForResult(
  result: Pick<BlindCheckResultState, 'inputSignature'> | null | undefined,
  reviewState: BlindCheckReviewState | null | undefined,
): BlindCheckReview | null {
  return reviewState?.status === 'success' && reviewState.inputSignature && reviewState.inputSignature === result?.inputSignature
    ? reviewState.review || null
    : null;
}

export function issueSummary(issues: BlindCheckIssue[]): BlindCheckSummary {
  const summary: BlindCheckSummary = { high: 0, medium: 0, low: 0, total: 0 };
  for (const issue of issues || []) {
    if (issue.severity === 'high') summary.high += issue.count;
    else if (issue.severity === 'medium') summary.medium += issue.count;
    else summary.low += issue.count;
    summary.total += issue.count;
  }
  return summary;
}

function groupKey(group: Pick<BlindCheckFindingGroup, 'ruleId' | 'severity' | 'message' | 'candidate'>): string {
  return `${group.ruleId}\u0001${group.severity}\u0001${group.message}\u0001${group.candidate ? 1 : 0}`;
}

function countByKey(groups: BlindCheckFindingGroup[] | null | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  for (const group of groups || []) counts.set(groupKey(group), (counts.get(groupKey(group)) || 0) + Number(group.count || 0));
  return counts;
}

/** 修复后新出现或增多的问题：复查结果里比基准多出来的组和数量。 */
export function newProblemGroups(baselineGroups: BlindCheckFindingGroup[], finalGroups: BlindCheckFindingGroup[]): BlindCheckFindingGroup[] {
  const baseline = countByKey(baselineGroups);
  const added: BlindCheckFindingGroup[] = [];
  for (const group of finalGroups || []) {
    const extra = Number(group.count || 0) - (baseline.get(groupKey(group)) || 0);
    if (extra > 0) added.push({ ...group, count: extra });
  }
  return added;
}

/** 修复范围：勾选的程序可修复项，加上选 AI 修复时的全部非程序可修复问题。 */
export function fixScope(
  issues: BlindCheckIssue[],
  options: { fixRules: string[]; fixableRules: Set<string>; ai: boolean },
): BlindCheckIssue[] {
  const selected = new Set(options.fixRules || []);
  return (issues || []).filter((issue) => (options.fixableRules.has(issue.ruleId) ? selected.has(issue.ruleId) : options.ai === true));
}

/** 修复阶段交给 Agent 的待处理问题：不包含用户未勾选且程序可修的问题，扣除判为“不是问题”的候选。 */
export function buildOpenItems(input: {
  checkGroups: BlindCheckFindingGroup[];
  review: BlindCheckReview | null | undefined;
  afterGroups: BlindCheckFindingGroup[];
  fixRules: string[];
  fixableRules: Set<string>;
}): BlindCheckOpenItem[] {
  const selected = new Set(input.fixRules || []);
  const afterByKey = new Map((input.afterGroups || []).map((group) => [groupKey(group), group]));
  const open: BlindCheckOpenItem[] = [];
  for (const group of input.checkGroups || []) {
    if (input.fixableRules.has(group.ruleId) && !selected.has(group.ruleId)) continue;
    const after = afterByKey.get(groupKey(group));
    const counts = candidateCounts(group, input.review?.verdicts);
    const remaining = Math.max(0, Number(after?.count || 0) - counts.not_problem);
    if (!remaining) continue;
    open.push({
      id: group.id || `g${open.length}`,
      source: 'program',
      title: group.message,
      rule: group.ruleTitle,
      severity: group.severity,
      remaining,
      hint: (after?.samples || group.samples || []).map((sample) => sample.hint).find(Boolean) || '',
      locations: (after?.items || []).slice(0, MAX_OPEN_LOCATIONS).map((item) => ({ target: item.locator, where: item.where, text: item.text })),
      ...(group.candidate && input.review ? {
        verdicts: (group.items || []).map((item, index) => ({
          text: item.text,
          verdict: itemVerdict(group, index, input.review?.verdicts).verdict as 'problem' | 'not_problem' | 'uncertain',
        })),
      } : {}),
    });
  }
  for (const issue of input.review?.issues || []) {
    open.push({
      id: issue.id,
      source: 'ai',
      title: issue.title,
      severity: issue.severity,
      detail: issue.detail,
      suggestion: issue.suggestion,
      locations: issue.locations,
    });
  }
  return open;
}

export interface DispositionValidationResult {
  value: BlindCheckDisposition | null;
  issues: ReviewValidationIssue[];
}

/** 处理结果提交校验：每个待处理问题恰好一条结论，人工处理要写明原因和做法，条款编号要存在。 */
export function validateDispositionOutput(
  content: string,
  input: { openItems: BlindCheckOpenItem[]; clauses: BlindCheckClause[] },
): DispositionValidationResult {
  const parsed = parseJsonObject(content);
  if (!parsed.value) return { value: null, issues: parsed.issues };
  const raw = parsed.value;
  const issues: ReviewValidationIssue[] = [];
  if (!validateDispositionSchema(raw)) {
    for (const item of (validateDispositionSchema.errors || []).slice(0, 20)) {
      issues.push(blocking(`${DISPOSITION_OUTPUT_FILE} 结构无效：${item.instancePath || '/'} ${item.message}`, {
        file: DISPOSITION_OUTPUT_FILE,
        path: item.instancePath || '/',
      }));
    }
    return { value: null, issues };
  }
  const disposition = raw as unknown as BlindCheckDisposition;
  const openIds = new Set(input.openItems.map((item) => item.id));
  const seen = new Set<string>();
  for (const item of disposition.items) {
    if (!openIds.has(item.id)) issues.push(blocking(`${item.id} 不在待处理问题里，只能对待处理问题.json 中的编号下结论`));
    if (seen.has(item.id)) issues.push(blocking(`${item.id} 重复`));
    seen.add(item.id);
    if (item.action === 'manual' && (!item.reason.trim() || !item.suggestion.trim())) {
      issues.push(blocking(`${item.id} 留给人工处理时 reason 和 suggestion 都要填写：为什么不能自动修改、人工应该怎么改`));
    }
  }
  const missing = [...openIds].filter((id) => !seen.has(id));
  if (missing.length) issues.push(blocking(`以下待处理问题还没有处理结论：${missing.join('、')}`));
  const clauseIds = new Set((input.clauses || []).map((clause) => clause.id));
  const unknown = disposition.clauses.filter((clause) => !clauseIds.has(clause.id)).map((clause) => clause.id);
  if (unknown.length) issues.push(blocking(`条款编号不存在：${unknown.join('、')}`));
  if (issues.length) return { value: null, issues };
  return { value: disposition, issues: [] };
}

function imageText(image: BlindCheckDumpImage | undefined): string {
  return normalizeForMatch(`${image?.name || ''}${image?.description || ''}${image?.title || ''}`);
}

/**
 * AI 问题的位置是否已消除：摘录原文在最终文档找不到即视为已修改。
 * 图片只有摘录的是替代文字（alt）才能核对；图片画面里的文字或标志始终算待处理。
 */
export function locationResolved(
  location: BlindCheckAiIssue['locations'][number],
  finalText: string,
  reviewImages: BlindCheckDumpImage[] | undefined,
  finalImages: BlindCheckDumpImage[] | undefined,
): boolean {
  const wanted = normalizeForMatch(location.text);
  if (!wanted || location.unverified) return false;
  if (/^img[0-9]+$/.test(location.target)) {
    if (location.image_part !== 'alt') return false;
    const before = (reviewImages || []).find((item) => item.id === location.target);
    if (!before || !imageText(before).includes(wanted)) return false;
    return !(finalImages || []).some((item) => imageText(item).includes(wanted));
  }
  return !finalText.includes(wanted);
}

/** 修复结果逐条对账：处理状态以复查为准，不采信 Agent 的说法。 */
export function buildFixItems(input: {
  scope: BlindCheckIssue[];
  checkGroups: BlindCheckFindingGroup[];
  review: BlindCheckReview | null | undefined;
  finalGroups: BlindCheckFindingGroup[];
  newGroups: BlindCheckFindingGroup[];
  dispositions?: Map<string, { id: string; action: string; reason: string; suggestion: string }>;
  edits?: BlindCheckFixEdit[];
  refreshedClauses?: Array<{ id: string; status: string; explanation: string }>;
  unavailable?: string;
  finalDumpText?: string;
  reviewImages?: BlindCheckDumpImage[];
  finalImages?: BlindCheckDumpImage[];
}): BlindCheckFixItem[] {
  const groupsById = new Map((input.checkGroups || []).map((group) => [group.id, group]));
  const aiIssuesById = new Map((input.review?.issues || []).map((issue) => [issue.id, issue]));
  const finalByKey = new Map((input.finalGroups || []).map((group) => [groupKey(group), group]));
  const clauseStatus = new Map((input.refreshedClauses || []).map((clause) => [clause.id, clause.status]));
  const finalText = normalizeForMatch(input.finalDumpText || '');
  const editsByIssue = new Map<string, BlindCheckFixEdit[]>();
  for (const edit of input.edits || []) {
    if (!edit.issue) continue;
    editsByIssue.set(edit.issue, [...(editsByIssue.get(edit.issue) || []), edit]);
  }
  const sampleOccurrence = (sample: { where: string; text: string; detail?: string }): BlindCheckOccurrence => ({
    where: sample.where,
    text: sample.text,
    notes: sample.detail ? [sample.detail] : [],
  });
  const pendingReason = (issue: BlindCheckIssue, pending: number): { reason: string; suggestion: string } => {
    const disposition = input.dispositions?.get(issue.id);
    if (issue.uncertain && !disposition) return { reason: '无法确定是否违反要求，需要人工确认', suggestion: issue.hint };
    if (disposition?.action === 'manual') return { reason: disposition.reason, suggestion: disposition.suggestion || issue.hint };
    if (disposition?.action === 'fixed') return { reason: `已尝试修改，复查仍有 ${pending} 处`, suggestion: issue.hint };
    if (input.unavailable) return { reason: `自动修复未完成：${input.unavailable}`, suggestion: issue.hint };
    return { reason: '自动修复无法处理', suggestion: issue.hint };
  };

  const items: BlindCheckFixItem[] = (input.scope || []).map((issue) => {
    let pending = issue.count;
    let pendingOccurrences = issue.occurrences;
    if (issue.kind === 'rule') {
      const group = groupsById.get(issue.id);
      const counts = group ? candidateCounts(group, input.review?.verdicts) : { problem: issue.count, not_problem: 0, uncertain: 0 };
      const finalGroup = group ? finalByKey.get(groupKey(group)) : undefined;
      pending = Math.min(Math.max(0, Number(finalGroup?.count || 0) - counts.not_problem), issue.count);
      const dismissed = new Set((group?.candidate && input.review ? group.items || [] : [])
        .filter((_item, index) => itemVerdict(group as BlindCheckFindingGroup, index, input.review?.verdicts).verdict === 'not_problem')
        .map((item) => normalizeForMatch(item.text)));
      pendingOccurrences = (finalGroup?.samples || []).filter((sample) => !dismissed.has(normalizeForMatch(sample.text))).map(sampleOccurrence);
    } else if (issue.kind === 'ai') {
      const locations = aiIssuesById.get(issue.id)?.locations || [];
      const unresolved = input.finalDumpText ? locations.filter((location) => !locationResolved(location, finalText, input.reviewImages, input.finalImages)) : locations;
      pending = locations.length ? unresolved.length : issue.count;
      pendingOccurrences = locations.length ? unresolved.map(aiLocationOccurrence) : issue.occurrences;
    } else {
      pending = clauseStatus.get(issue.id) === 'pass' ? 0 : 1;
    }
    const reason = pending
      ? issue.kind === 'clause' ? { reason: '需要人工核对是否满足招标要求', suggestion: issue.explanation } : pendingReason(issue, pending)
      : { reason: '', suggestion: '' };
    return {
      id: issue.id,
      category: issue.category,
      severity: issue.severity,
      message: issue.message,
      count: issue.count,
      fixed: issue.count - pending,
      pending,
      isNew: false,
      reason: reason.reason,
      suggestion: reason.suggestion,
      pendingOccurrences: pending ? pendingOccurrences.slice(0, MAX_PENDING_SAMPLES) : [],
      edits: editsByIssue.get(issue.id) || [],
    };
  });

  (input.newGroups || []).forEach((group, index) => {
    items.push({
      id: `n${index}`,
      category: group.category,
      severity: group.severity,
      message: group.message,
      count: Number(group.count || 0),
      fixed: 0,
      pending: Number(group.count || 0),
      isNew: true,
      reason: '修复后新出现，请人工核对',
      suggestion: sharedHint(group.samples),
      pendingOccurrences: (group.samples || []).slice(0, MAX_PENDING_SAMPLES).map(sampleOccurrence),
      edits: [],
    });
  });
  return items;
}

/** 修复后的风险汇总：按逐条对账的待人工处理处数计（含修复后新出现的）。 */
export function pendingSummary(items: BlindCheckFixItem[] | null | undefined): BlindCheckSummary {
  const summary: BlindCheckSummary = { high: 0, medium: 0, low: 0, total: 0 };
  for (const item of items || []) {
    if (item.severity === 'high') summary.high += item.pending;
    else if (item.severity === 'medium') summary.medium += item.pending;
    else summary.low += item.pending;
    summary.total += item.pending;
  }
  return summary;
}
