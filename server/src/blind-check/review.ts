// 暗标 AI 复核的数据协议（移植自桌面 blindCheckReview.cjs）：
// 输出 JSON 结构校验、候选判定/条款引用覆盖校验、最终问题清单合并。
import Ajv from 'ajv';
import type {
  BlindCheckAiIssue,
  BlindCheckCategory,
  BlindCheckClause,
  BlindCheckFindingGroup,
  BlindCheckIssue,
  BlindCheckOccurrence,
  BlindCheckResultState,
  BlindCheckReview,
  BlindCheckReviewState,
  BlindCheckSeverity,
  BlindCheckSummary,
} from './types';

export const REVIEW_OUTPUT_FILE = '复核结果.json';
export const CATEGORIES = ['privacy', 'structure', 'page', 'paragraph', 'font', 'text', 'table', 'consistency', 'image'] as const;
export const SEVERITIES = ['high', 'medium', 'low'] as const;
const CLAUSE_STATUSES = ['pass', 'fail', 'unknown'] as const;
const VERDICTS = ['problem', 'not_problem', 'uncertain'] as const;
const COVERAGE_WINDOW = 6;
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

const ajv = new Ajv({ allErrors: true, strict: true });
const validateReviewSchema = ajv.compile(REVIEW_SCHEMA as unknown as object);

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
