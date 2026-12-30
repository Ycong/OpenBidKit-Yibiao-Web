// P0-3 商务模板「普通字段 AI 自动填值」：结合项目信息、招标解析、全局事实、资信库白名单事实
// 与招标文件摘录，分批生成普通字段建议值 + 来源依据 + needs_review 标记。
//
// 设计约束：
//  - 只预填普通字段（text / choice / select）；跳过附件、整表、规则表字段、人工签字/盖章字段；
//  - 已有人工填写值不覆盖（跳过并在 summary.skippedExisting 计数）；
//  - 每个写入值必须至少带一条来源依据，否则降级为 needs_review 且不给出可回填值；
//  - 选填留空（blank）只允许字段名称/说明/上下文明确标注选填时使用；
//  - 金额小写→大写由程序确定性换算（toChineseAmount），不交给 AI 猜测；
//  - 结果只作为「建议」返回，不直接写入 values.json；由前端确认后再调用 saveBidTemplateFields 回填。
import { toChineseAmount } from './boqCalculator';
import { normalizeBidTemplateFieldValues } from './bidTemplateValidation';
import type { BidTemplateFieldDefinition, BidTemplateFieldFillValue } from './bidTemplate';

export type BidTemplateAutoFillFieldKind = 'text' | 'choice' | 'select';

export type BidTemplateAutoFillEvidenceSource =
  | 'project'
  | 'tender-analysis'
  | 'global-facts'
  | 'credential-library'
  | 'tender-file'
  | 'existing-values'
  | 'field-options'
  | 'linked-field';

export interface BidTemplateAutoFillEvidence {
  source: BidTemplateAutoFillEvidenceSource | string;
  ref?: string;
  quote?: string;
}

export interface BidTemplateAutoFillContext {
  project: { name?: string; projectCode?: string; bidderName?: string; description?: string };
  tenderAnalysis?: string;
  globalFacts?: string;
  credentialFacts?: string;
  tenderExcerpt?: string;
}

export interface BidTemplateAutoFillInput {
  fields: BidTemplateFieldDefinition[];
  existingValues?: Record<string, unknown> | null;
  context: BidTemplateAutoFillContext;
}

export interface BidTemplateAutoFillDeps {
  requestJson: (request: Record<string, unknown>) => Promise<unknown>;
  onProgress?: (message: string, progress: number) => void;
  shouldCancel?: () => boolean;
  /** 每批送入 AI 的字段数，默认 20。 */
  batchSize?: number;
}

export type BidTemplateAutoFillAction = 'value' | 'option' | 'selected' | 'blank' | 'needs_review';

export interface BidTemplateAutoFillSuggestion {
  id: string;
  name: string;
  kind: BidTemplateAutoFillFieldKind;
  action: BidTemplateAutoFillAction;
  confidence: number;
  needsReview: boolean;
  /** 可回填值；needs_review 且无依据时缺省。 */
  fill?: BidTemplateFieldFillValue;
  evidence: BidTemplateAutoFillEvidence[];
  reason?: string;
}

export interface BidTemplateAutoFillSummary {
  candidates: number;
  suggested: number;
  blank: number;
  needsReview: number;
  skippedExisting: number;
  batches: number;
}

export interface BidTemplateAutoFillResult {
  ok: true;
  suggestions: BidTemplateAutoFillSuggestion[];
  summary: BidTemplateAutoFillSummary;
  warnings: string[];
  generatedAt: string;
}

const FIELD_KINDS = new Set(['choice', 'select', 'attachment', 'table']);

const OPTIONAL_FIELD_PATTERN = /选填|可选|如不适用|如无|若无|如有|无需填写|可不填|非必须|不适用可不填/;

const EVIDENCE_SOURCE_LABELS: Record<string, string> = {
  project: '项目信息',
  'tender-analysis': '招标解析结果',
  'global-facts': '全局事实',
  'credential-library': '资信库事实',
  'tender-file': '招标文件原文',
  'existing-values': '已填字段',
  'field-options': '字段可选项',
  'linked-field': '联动字段',
};

function taskCancelledError(): Error {
  const error = new Error('任务已取消') as Error & { code?: string };
  error.code = 'TASK_CANCELLED';
  return error;
}

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

function truncate(value: unknown, maxChars: number): string {
  const content = text(value);
  return content.length > maxChars ? `${content.slice(0, maxChars)}\n…（已截断）` : content;
}

function fieldKindOf(field: BidTemplateFieldDefinition): 'text' | BidTemplateAutoFillFieldKind | 'attachment' | 'table' {
  const kind = String(field.kind || 'text');
  return FIELD_KINDS.has(kind) ? (kind as BidTemplateAutoFillFieldKind | 'attachment' | 'table') : 'text';
}

/** 可参与自动预填的普通字段：text / choice / select，排除规则表、附件、整表与人工填写字段。 */
export function isBidTemplateAutoFillCandidate(field: BidTemplateFieldDefinition): boolean {
  const kind = fieldKindOf(field);
  if (kind === 'attachment' || kind === 'table') return false;
  if (field.fill_by === 'rule' || field.fill_by === 'manual' || field.signature === true) return false;
  return true;
}

function isOptionalField(field: BidTemplateFieldDefinition): boolean {
  return OPTIONAL_FIELD_PATTERN.test([
    field.name,
    field.instruction,
    field.context,
    field.section,
    field.subject,
  ].filter(Boolean).join(' '));
}

function existingFillPresent(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.blank === true) return false;
  if (Array.isArray(record.selected)) return record.selected.some((entry) => text(entry));
  if (text(record.value)) return true;
  if (text(record.option)) return true;
  if (text(record.image)) return true;
  return false;
}

function amountLinkRole(name: string): 'upper' | 'lower' | null {
  if (/大写/.test(name)) return 'upper';
  if (/小写/.test(name)) return 'lower';
  return null;
}

function amountLinkBase(name: string): string {
  return name
    .replace(/[（(]\s*(?:大写|小写)\s*[）)]/g, '')
    .replace(/大写|小写/g, '')
    .replace(/[\s：:]/g, '');
}

/** 找出名称成对的「…（小写）/…（大写）」金额字段。 */
export function findBidTemplateAmountPairs(fields: BidTemplateFieldDefinition[]): Array<{
  lower: BidTemplateFieldDefinition;
  upper: BidTemplateFieldDefinition;
}> {
  const lowers = new Map<string, BidTemplateFieldDefinition[]>();
  const uppers = new Map<string, BidTemplateFieldDefinition[]>();
  for (const field of fields || []) {
    const name = text(field?.name);
    if (!name) continue;
    const role = amountLinkRole(name);
    if (!role) continue;
    const base = amountLinkBase(name);
    if (!base) continue;
    const target = role === 'lower' ? lowers : uppers;
    target.set(base, [...(target.get(base) || []), field]);
  }
  const pairs: Array<{ lower: BidTemplateFieldDefinition; upper: BidTemplateFieldDefinition }> = [];
  for (const [base, lowerList] of lowers.entries()) {
    const upperList = uppers.get(base) || [];
    const count = Math.min(lowerList.length, upperList.length);
    for (let index = 0; index < count; index += 1) {
      pairs.push({ lower: lowerList[index], upper: upperList[index] });
    }
  }
  return pairs;
}

function buildExistingFilledText(
  fields: BidTemplateFieldDefinition[],
  existingValues: Record<string, unknown> | null | undefined,
): string {
  const lines: string[] = [];
  for (const field of fields) {
    const item = existingValues?.[field.id];
    if (!existingFillPresent(item)) continue;
    const record = item as Record<string, unknown>;
    const value = Array.isArray(record.selected)
      ? record.selected.map((entry) => text(entry)).filter(Boolean).join('、')
      : text(record.option) || text(record.value);
    if (value) lines.push(`- ${field.name || field.id}：${truncate(value, 200)}`);
  }
  const joined = lines.join('\n');
  return joined.length > 4000 ? `${joined.slice(0, 4000)}\n…（已截断）` : joined;
}

function buildAutoFillMessages(
  input: BidTemplateAutoFillInput,
  fields: BidTemplateFieldDefinition[],
): Array<{ role: 'system' | 'user'; content: string }> {
  const context = input.context || { project: {} };
  const project = context.project || {};
  const projectText = [
    project.name ? `项目名称：${project.name}` : '',
    project.projectCode ? `项目编号：${project.projectCode}` : '',
    project.bidderName ? `投标人名称：${project.bidderName}` : '',
    project.description ? `项目说明：${truncate(project.description, 800)}` : '',
  ].filter(Boolean).join('\n');
  const existingText = buildExistingFilledText(input.fields, input.existingValues);
  const sources = [
    `【项目信息（source=project）】\n${projectText || '（无）'}`,
    `【招标解析结果（source=tender-analysis）】\n${truncate(context.tenderAnalysis, 12000) || '（无）'}`,
    `【全局事实（source=global-facts）】\n${truncate(context.globalFacts, 6000) || '（无）'}`,
    `【资信库事实（source=credential-library）】\n${truncate(context.credentialFacts, 8000) || '（无）'}`,
    `【招标文件原文摘录（source=tender-file）】\n${truncate(context.tenderExcerpt, 12000) || '（无）'}`,
    `【已填字段（source=existing-values）】\n${existingText || '（无）'}`,
  ];
  const fieldPayload = fields.map((field) => ({
    id: field.id,
    name: field.name,
    subject: field.subject,
    section: field.section,
    kind: fieldKindOf(field),
    ...(field.fill_by ? { fill_by: field.fill_by } : {}),
    ...(Array.isArray(field.options) && field.options.length ? { options: field.options } : {}),
    ...(field.instruction ? { instruction: truncate(field.instruction, 240) } : {}),
    ...(field.context ? { context: truncate(field.context, 240) } : {}),
  }));
  const system = [
    '你是投标文件商务模板的字段预填助手。请只依据用户消息中列出的资料，为「待填字段」逐项给出预填建议。',
    '硬性要求：',
    '1. 绝不编造。企业名称、资质证书编号、业绩、人员、金额、日期、有效期、统一社会信用代码等必须有资料明确依据；资料没有就返回 needs_review，不得猜测补齐。',
    '2. 每个非 blank 的建议必须附 evidence 数组（至少一条）：{"source":"project|tender-analysis|global-facts|credential-library|tender-file|existing-values|field-options","ref":"资料中的小节/字段名","quote":"资料原文依据（尽量逐字摘录，不超过160字）"}。',
    '3. 字段类型决定返回键：kind=text 用 value 字符串；kind=choice 用 selected 字符串数组（只能取 options 中的值）；kind=select 用 option 字符串（只能取 options 中的值）。',
    '4. 只有字段名称/说明/上下文明确写有“选填、可选、如不适用、如无、若无、如有、无需填写、可不填、非必须”等字样时，才允许"action":"blank"；否则不得留空。',
    '5. 不确定、资料冲突、或缺少关键信息时，返回 {"id":"...","action":"needs_review","confidence":0~1,"reason":"缺少什么信息"}。',
    '6. 金额大小写字段分别给出值；大小写换算由程序完成。投标人名称、项目名称等同一事实在所有字段中必须保持一致。',
    '7. 严格只输出 JSON 对象：{"suggestions":[{"id":"字段id","action":"value|option|selected|blank|needs_review","value":"...","option":"...","selected":["..."],"confidence":0.0~1.0,"evidence":[...],"reason":"..."}]}。不要输出 Markdown 代码块，不要输出解释文字。',
  ].join('\n');
  const user = [
    ...sources,
    `【待填字段】\n${JSON.stringify(fieldPayload, null, 2)}`,
    '请为以上每个字段给出一条建议，输出严格 JSON：{"suggestions":[...]}。',
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

function resolveAiObject(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof value === 'string') {
    let content = value.trim();
    const fenced = content.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n```\s*$/);
    if (fenced) content = fenced[1].trim();
    try {
      value = JSON.parse(content);
    } catch {
      throw new Error('AI 返回的预填结果不是有效 JSON。');
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('AI 返回的预填结果不是 JSON 对象。');
  }
  return value as Record<string, unknown>;
}

function parseAiSuggestions(raw: unknown): Array<Record<string, unknown>> {
  const direct = Array.isArray(raw) ? raw : null;
  if (direct) return direct.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
  const object = resolveAiObject(raw);
  const list = object.suggestions;
  if (!Array.isArray(list)) throw new Error('AI 返回的预填结果缺少 suggestions 数组。');
  return list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
}

function clampConfidence(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0.6;
  return Math.max(0, Math.min(1, number));
}

function normalizeEvidence(value: unknown): BidTemplateAutoFillEvidence[] {
  const list = Array.isArray(value) ? value : [];
  const result: BidTemplateAutoFillEvidence[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const source = text(record.source);
    const quote = text(record.quote ?? record.excerpt ?? record.value);
    const ref = text(record.ref ?? record.section ?? record.field);
    if (!source && !quote && !ref) continue;
    result.push({
      source: source || 'tender-analysis',
      ...(ref ? { ref } : {}),
      ...(quote ? { quote } : {}),
    });
  }
  return result;
}

function evidenceLabel(evidence: BidTemplateAutoFillEvidence[]): string {
  return evidence
    .map((entry) => EVIDENCE_SOURCE_LABELS[entry.source] || entry.source)
    .filter((label, index, list) => label && list.indexOf(label) === index)
    .join('、');
}

interface RawFieldSuggestion {
  action?: unknown;
  value?: unknown;
  option?: unknown;
  selected?: unknown;
  confidence?: unknown;
  evidence?: unknown;
  needs_review?: unknown;
  reason?: unknown;
}

function normalizeSuggestion(
  field: BidTemplateFieldDefinition,
  raw: RawFieldSuggestion,
): BidTemplateAutoFillSuggestion {
  const kind = fieldKindOf(field) as BidTemplateAutoFillFieldKind;
  const base = {
    id: field.id,
    name: field.name,
    kind,
  };
  const confidence = clampConfidence(raw.confidence);
  const evidence = normalizeEvidence(raw.evidence);
  const actionText = text(raw.action);
  const reasonText = text(raw.reason);

  const review = (
    reason: string,
    fill?: BidTemplateFieldFillValue,
    action: BidTemplateAutoFillAction = 'needs_review',
  ): BidTemplateAutoFillSuggestion => ({
    ...base,
    action,
    confidence,
    needsReview: true,
    ...(fill ? { fill } : {}),
    evidence,
    reason,
  });

  if (actionText === 'needs_review' || raw.needs_review === true) {
    return review(reasonText || 'AI 无法从资料中确定该字段，请人工核对。');
  }

  if (actionText === 'blank') {
    if (!isOptionalField(field)) {
      return review('该字段未标明可选，不能自动留空，请人工填写。');
    }
    return {
      ...base,
      action: 'blank',
      confidence,
      needsReview: false,
      fill: { id: field.id, blank: true },
      evidence,
      reason: reasonText || '字段标注为选填且资料无适用内容，建议留空。',
    };
  }

  if (!actionText && raw.value === undefined && raw.option === undefined && raw.selected === undefined) {
    return review('AI 未给出可回填值，请人工核对。');
  }

  let rawFill: Record<string, unknown> | null = null;
  if (kind === 'text') {
    rawFill = { id: field.id, value: text(raw.value) };
  } else if (kind === 'choice') {
    const selected = Array.isArray(raw.selected)
      ? raw.selected.map((entry) => text(entry)).filter(Boolean)
      : text(raw.value)
        ? [text(raw.value)]
        : [];
    rawFill = { id: field.id, selected };
  } else if (kind === 'select') {
    rawFill = { id: field.id, option: text(raw.option ?? raw.value) };
  }
  if (!rawFill) {
    return review('字段类型不支持自动预填，请人工填写。');
  }
  const normalized = normalizeBidTemplateFieldValues([field], [rawFill]);
  const blocking = normalized.issues.find((entry) => entry.severity === 'blocking');
  if (blocking) {
    return review(blocking.message);
  }
  const fill = normalized.values[0];
  if (!fill) {
    return review('AI 给出的值未通过本地校验，请人工核对。');
  }
  if (!evidence.length) {
    return review('AI 未提供可核验的来源依据，已忽略该建议，请人工核对。');
  }
  const needsReview = confidence < 0.7 || reasonText.includes('待核对') || reasonText.includes('不确定');
  const action: BidTemplateAutoFillAction = kind === 'text' ? 'value' : kind === 'choice' ? 'selected' : 'option';
  return {
    ...base,
    action,
    confidence,
    needsReview,
    fill,
    evidence,
    ...(needsReview
      ? { reason: reasonText || `依据来自${evidenceLabel(evidence)}，置信度较低，请人工核对。` }
      : reasonText
        ? { reason: reasonText }
        : {}),
  };
}

/**
 * 对普通字段执行 AI 自动预填，返回逐项建议（不落盘）。
 * 每个候选字段都会出现在 suggestions 中：可预填项带 fill；无法确定项 needsReview=true。
 */
export async function autoFillBidTemplateFields(
  input: BidTemplateAutoFillInput,
  deps: BidTemplateAutoFillDeps,
): Promise<BidTemplateAutoFillResult> {
  const reportProgress = (message: string, progress: number) => deps.onProgress?.(message, progress);
  const checkCancelled = () => {
    if (deps.shouldCancel?.()) throw taskCancelledError();
  };
  const allFields = Array.isArray(input.fields) ? input.fields.filter((field) => field && field.id) : [];
  const existingValues = input.existingValues || {};
  const candidateFields: BidTemplateFieldDefinition[] = [];
  let skippedExisting = 0;
  for (const field of allFields) {
    if (!isBidTemplateAutoFillCandidate(field)) continue;
    if (existingFillPresent(existingValues[field.id])) {
      skippedExisting += 1;
      continue;
    }
    candidateFields.push(field);
  }
  const batchSize = Math.max(1, Math.min(50, Math.floor(Number(deps.batchSize) || 20)));
  const batchCount = Math.ceil(candidateFields.length / batchSize);
  const warnings: string[] = [];
  const byField = new Map(candidateFields.map((field) => [field.id, field]));
  const processed = new Map<string, BidTemplateAutoFillSuggestion>();
  let successfulBatches = 0;
  let lastError: unknown;

  reportProgress(`共 ${candidateFields.length} 个普通字段待预填（跳过已填 ${skippedExisting} 个）`, 5);
  checkCancelled();

  for (let batchIndex = 0; batchIndex < batchCount; batchIndex += 1) {
    const batch = candidateFields.slice(batchIndex * batchSize, (batchIndex + 1) * batchSize);
    const percent = Math.min(90, 10 + Math.round((batchIndex / Math.max(1, batchCount)) * 75));
    reportProgress(`正在预填第 ${batchIndex + 1}/${batchCount} 批字段（共 ${candidateFields.length} 个）`, percent);
    checkCancelled();
    try {
      const response = await deps.requestJson({
        messages: buildAutoFillMessages(input, batch),
        temperature: 0.1,
        logTitle: `商务模板字段预填-${batchIndex + 1}/${batchCount}`,
      });
      checkCancelled();
      const items = parseAiSuggestions(response);
      for (const item of items) {
        const id = text(item.id);
        const field = byField.get(id);
        if (!field || processed.has(id)) continue;
        processed.set(id, normalizeSuggestion(field, item as RawFieldSuggestion));
      }
      successfulBatches += 1;
    } catch (error) {
      if ((error as { code?: string })?.code === 'TASK_CANCELLED') throw error;
      const message = error instanceof Error ? error.message : String(error);
      lastError = error;
      warnings.push(`第 ${batchIndex + 1}/${batchCount} 批字段 AI 预填失败：${message}`);
    }
  }

  if (batchCount > 0 && successfulBatches === 0) {
    throw new Error(`商务模板字段预填失败：${warnings[warnings.length - 1] || lastError || 'AI 服务不可用'}`);
  }

  // AI 未返回的字段：明确标为待人工核对。
  for (const field of candidateFields) {
    if (processed.has(field.id)) continue;
    processed.set(field.id, {
      id: field.id,
      name: field.name,
      kind: fieldKindOf(field) as BidTemplateAutoFillFieldKind,
      action: 'needs_review',
      confidence: 0,
      needsReview: true,
      evidence: [],
      reason: 'AI 未给出明确建议，请人工核对。',
    });
  }

  // 金额大小写联动：小写 -> 大写由程序确定性换算，覆盖 AI 的大写建议，避免大小写不一致。
  reportProgress('正在校验建议并联动金额大小写', 95);
  checkCancelled();
  for (const pair of findBidTemplateAmountPairs(allFields)) {
    const upper = pair.upper;
    if (!isBidTemplateAutoFillCandidate(upper) || existingFillPresent(existingValues[upper.id])) continue;
    const lowerSuggestion = processed.get(pair.lower.id);
    const lowerExisting = existingValues[pair.lower.id] as { value?: unknown; blank?: unknown } | undefined;
    const lowerValue = lowerSuggestion?.fill && !lowerSuggestion.fill.blank
      ? text(lowerSuggestion.fill.value)
      : text(lowerExisting?.value);
    if (!lowerValue) continue;
    const converted = toChineseAmount(lowerValue);
    if (!converted) continue;
    const dependentReview = Boolean(lowerSuggestion?.needsReview);
    processed.set(upper.id, {
      id: upper.id,
      name: upper.name,
      kind: 'text',
      action: 'value',
      confidence: lowerSuggestion?.confidence ?? 0.85,
      needsReview: dependentReview,
      fill: { id: upper.id, value: converted },
      evidence: [{ source: 'linked-field', ref: pair.lower.id, quote: `${pair.lower.name}：${lowerValue}` }],
      reason: `由「${pair.lower.name}」自动换算大写金额，请与招标文件核对币种与精度。`,
    });
  }

  const suggestions = candidateFields.map((field) => processed.get(field.id)).filter(Boolean) as BidTemplateAutoFillSuggestion[];
  const summary: BidTemplateAutoFillSummary = {
    candidates: candidateFields.length,
    suggested: suggestions.filter((item) => item.fill && !item.fill.blank && !item.needsReview).length,
    blank: suggestions.filter((item) => item.fill?.blank === true).length,
    needsReview: suggestions.filter((item) => item.needsReview).length,
    skippedExisting,
    batches: batchCount,
  };
  reportProgress('商务模板字段预填建议已生成', 100);
  return {
    ok: true,
    suggestions,
    summary,
    warnings,
    generatedAt: new Date().toISOString(),
  };
}
