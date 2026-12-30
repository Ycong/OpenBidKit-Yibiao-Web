// 商务模板字段语义分类（Web 版，对应桌面 Agent 通读模版正文后的槽位分类）。
//
// 桌面流程：scan-template-fields 产出带定位号的模版正文与候选 → Agent 通读正文输出
// { fields, ignored_candidate_ids, positions, removals, headings, repeats, table_expansions }
// → expandClassification 展开成逐候选字段 → apply-template-fields 写入内容控件。
// Web 端：LLM 一次性输出同一结构的分类 JSON，本地做结构校验与自动修复（未知候选、漏分类、
// 无效补充位置、同名冲突等），再展开为 apply-template-fields 请求；AI 不可用或失败时回退
// 本地确定性分类（buildTemplateFieldSelections），保证抽取流程始终可用。
import { splitTemplateTextByChapter, buildBidTemplateClassificationMessages, type BidTemplatePromptContext } from './bidTemplatePrompt';

export interface BidTemplateCandidate {
  candidate_id?: string;
  kind?: string;
  text?: string;
  context?: string;
  suggested_name?: string;
  context_id?: string;
  chapter_id?: string;
  /** 候选所在段落路径（如 body/2:p），用于识别同段重复候选。 */
  location?: string;
  table_id?: string;
  row_number?: number;
  column_number?: number;
  options?: string[];
}

export interface BidTemplateChapterMeta {
  id: string;
  title: string;
  auto_fill: boolean;
  rule_page?: boolean;
  /** 章节内容模式（规则和页码 / 通用模板填写 / 投标函 / 报价清单等），用于注入专项指南。 */
  content_mode?: string;
  /** 规则和页码章节的应答依据：technical / business / both。 */
  rule_basis?: string;
  /** 章节抽取来源原件（多份招标 Word 时标明来自哪一份）。 */
  source?: string;
  /** 多原件场景下该章节在招标原件中可定位到的全部来源（供人工选源）。 */
  source_candidates?: string[];
  /** 章节在招标原件中的原始纸张方向；C# 缺省时沿用模板底稿末尾分节方向。 */
  orientation?: 'portrait' | 'landscape';
  /** 章节标题段：true 表示标题段带标题书签，false 表示本章没有标题段、导出时按目录标题插入一段。 */
  heading?: boolean;
  start_block: number;
  end_block: number;
}

/** 附件拆分子项（每个部分生成一个独立字段）。 */
export interface TemplateFieldPart {
  name: string;
  subject?: string;
  fill_by?: 'ai' | 'manual';
  instruction?: string;
}

/** apply-template-fields 的逐候选字段（同一字段多个位置展开为多条同名字段）。 */
export interface TemplateFieldSelection {
  candidate_id: string;
  name: string;
  subject: string;
  fill_by: 'ai' | 'manual' | 'rule';
  instruction?: string;
  parts?: TemplateFieldPart[];
}

/** Agent 补充的槽位（查漏补缺：普通空格、括号提示、缺失附件位等）。 */
export interface BidTemplatePosition {
  id: string;
  at: string;
  op: 'insert' | 'span' | 'choose' | 'attachment' | 'table';
  before?: string;
  after?: string;
  text?: string;
  options?: string[];
}

/** 导出时去掉的原文。 */
export interface BidTemplateRemoval {
  at: string;
  text: string;
  before?: string;
  after?: string;
  kind?: 'heading-number';
}

export interface BidTemplateHeading {
  chapter_id: string;
  at: string | null;
}

export interface BidTemplateRepeat {
  entries: Array<{ from: string; to?: string }>;
}

export interface BidTemplateTableExpansion {
  table_id: string;
  template_row: number;
  row_count: number;
}

/** 一个字段（可含多个位置）的 AI 分类写法。 */
export interface BidTemplateFieldGroup {
  name: string;
  subject: string;
  fill_by: 'ai' | 'manual' | 'rule';
  candidate_ids: string[];
  instruction?: string;
  parts?: TemplateFieldPart[];
}

/** 规范化后的完整槽位分类。 */
export interface BidTemplateClassification {
  fields: BidTemplateFieldGroup[];
  ignored_candidate_ids: string[];
  positions: BidTemplatePosition[];
  removals: BidTemplateRemoval[];
  headings: BidTemplateHeading[];
  repeats: BidTemplateRepeat[];
  table_expansions: BidTemplateTableExpansion[];
  warnings: string[];
}

/** 扫描候选里可作为最终字段的类型（与 C# TemplateFieldKinds 对应）。 */
const FIELD_CANDIDATE_KINDS = new Set<string>([
  'existing-content-control',
  'text-placeholder',
  'underlined-space',
  'hint-placeholder',
  'blank-gap',
  'after-label',
  'empty-table-cell',
  'checkbox-group',
  'attachment-slot',
  'attachment-note',
]);

/** 仅由桌面 Agent 生成的位置/格式类候选：Web 简化版直接忽略，保持原文不变。 */
const NON_FIELD_CANDIDATE_KINDS = new Set<string>(['table-slot', 'format-text', 'heading-number']);

const POSITION_OPS = new Set<string>(['insert', 'span', 'choose', 'attachment', 'table']);

/** 分组调用 AI 时单组模版正文的字符上限，超过则按章节拆组。 */
const MAX_GROUP_CHARS = 36000;

export function cleanFieldName(value: unknown): string {
  return String(value ?? '')
    .replace(/[【】[\]▣▢□■＿_]+/g, '')
    .replace(/^[\s：:、，,。.;；\-—]+|[\s：:、，,。.;；\-—]+$/g, '')
    .trim();
}

/** 从候选的 suggested_name 或上下文原句推导字段名称。 */
export function deriveTemplateFieldName(candidate: BidTemplateCandidate, index: number): string {
  const suggested = cleanFieldName(candidate.suggested_name);
  if (suggested) return suggested.slice(0, 40);
  const context = String(candidate.context || '');
  const markerIndex = context.search(/【/);
  const prefix = markerIndex > 0 ? cleanFieldName(context.slice(0, markerIndex)) : '';
  if (prefix) return prefix.slice(0, 24);
  const cleaned = cleanFieldName(context.replace(/【[^】]*】/g, ''));
  if (cleaned) return cleaned.slice(0, 24);
  return `字段${index + 1}`;
}

/**
 * 把扫描候选确定性地分类为 apply-template-fields 的 fields / ignored_candidate_ids。
 * 桌面版由 Agent 语义分类；Web 端作为 AI 不可用或失败时的兜底：字段类候选生成同名去重的字段，
 * 位置/格式类候选忽略。每个候选必须且只能归入一类，否则 apply-template-fields 会拒绝。
 */
export function buildTemplateFieldSelections(
  candidates: BidTemplateCandidate[],
  chapters: BidTemplateChapterMeta[] = [],
): { fields: TemplateFieldSelection[]; ignored_candidate_ids: string[]; warnings: string[] } {
  const chapterById = new Map(chapters.map((chapter) => [String(chapter.id || ''), chapter]));
  const usedNames = new Map<string, number>();
  const fields: TemplateFieldSelection[] = [];
  const ignored: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  // 同一段落里已有具体空位候选（下划线/占位符/空单元格等）时，段落末尾的 after-label 是重复候选，直接忽略。
  const blankNamesByLocation = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const kind = String(candidate?.kind || '').trim();
    if (kind === 'after-label' || NON_FIELD_CANDIDATE_KINDS.has(kind)) continue;
    const location = String(candidate?.location || '').trim();
    if (!location) continue;
    const name = cleanFieldName(candidate?.suggested_name);
    if (!name) continue;
    if (!blankNamesByLocation.has(location)) blankNamesByLocation.set(location, new Set());
    blankNamesByLocation.get(location)!.add(name);
  }
  candidates.forEach((candidate, index) => {
    const id = String(candidate?.candidate_id || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const kind = String(candidate.kind || '').trim();
    if (NON_FIELD_CANDIDATE_KINDS.has(kind) || (kind && !FIELD_CANDIDATE_KINDS.has(kind))) {
      ignored.push(id);
      return;
    }
    if (kind === 'after-label') {
      const location = String(candidate.location || '').trim();
      const sameName = blankNamesByLocation.get(location)?.has(cleanFieldName(candidate.suggested_name));
      if (sameName) {
        ignored.push(id);
        return;
      }
    }
    const baseName = deriveTemplateFieldName(candidate, index);
    const count = usedNames.get(baseName) || 0;
    usedNames.set(baseName, count + 1);
    const name = count === 0 ? baseName : `${baseName}（${count + 1}）`;
    const chapter = candidate.chapter_id ? chapterById.get(String(candidate.chapter_id)) : undefined;
    const subject = cleanFieldName(chapter?.title) || '投标文件';
    // 自动填写章节的字段标为 ai（不附加签章标记）；非自动填写章节标为 manual。
    const fillBy: TemplateFieldSelection['fill_by'] = chapter && chapter.auto_fill === false ? 'manual' : 'ai';
    fields.push({ candidate_id: id, name, subject, fill_by: fillBy });
  });
  if (!fields.length && candidates.length) warnings.push('模板候选字段均无法生成可填字段');
  return { fields, ignored_candidate_ids: ignored, warnings };
}

/** 本地确定性分类（无 AI 或 AI 失败时兜底），结果形状与 AI 分类一致。 */
export function buildLocalClassification(
  candidates: BidTemplateCandidate[],
  chapters: BidTemplateChapterMeta[] = [],
): BidTemplateClassification {
  const selections = buildTemplateFieldSelections(candidates, chapters);
  const fields: BidTemplateFieldGroup[] = selections.fields.map((selection) => ({
    name: selection.name,
    subject: selection.subject,
    fill_by: selection.fill_by,
    candidate_ids: [selection.candidate_id],
    ...(selection.instruction ? { instruction: selection.instruction } : {}),
  }));
  return {
    fields,
    ignored_candidate_ids: selections.ignored_candidate_ids,
    positions: [],
    removals: [],
    headings: [],
    repeats: [],
    table_expansions: [],
    warnings: selections.warnings,
  };
}

function asRecordArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim();
}

function normalizeFillBy(value: unknown): string {
  return textOf(value).toLowerCase();
}

/** 候选类型映射到最终字段类型（与 C# TemplateFieldKinds.ToFieldKind 一致）。 */
function candidateFieldKind(candidate: BidTemplateCandidate | undefined, position: BidTemplatePosition | undefined): string {
  if (position) {
    if (position.op === 'choose') return 'select';
    if (position.op === 'attachment') return 'attachment';
    if (position.op === 'table') return 'table';
    return 'text';
  }
  switch (String(candidate?.kind || '')) {
    case 'checkbox-group':
      return 'choice';
    case 'alternatives':
      return 'select';
    case 'attachment-slot':
    case 'attachment-note':
      return 'attachment';
    case 'table-slot':
      return 'table';
    default:
      return 'text';
  }
}

function fieldIdentity(field: BidTemplateFieldGroup): string {
  return JSON.stringify([
    field.subject,
    field.fill_by,
    field.instruction || '',
    (field.parts || []).map((part) => [
      part.name,
      part.subject || field.subject,
      part.fill_by || field.fill_by,
      part.instruction || field.instruction || '',
    ]),
  ]);
}

function normalizeParts(value: unknown, fieldName: string, warnings: string[]): TemplateFieldPart[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const parts: TemplateFieldPart[] = [];
  const usedNames = new Map<string, number>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const rawName = textOf(record.name);
    if (!rawName) continue;
    const count = usedNames.get(rawName) || 0;
    usedNames.set(rawName, count + 1);
    const name = count === 0 ? rawName : `${rawName}（${count + 1}）`;
    if (count > 0) warnings.push(`字段「${fieldName}」的附件拆分项重名，已改为「${name}」`);
    const rawFillBy = normalizeFillBy(record.fill_by);
    const part: TemplateFieldPart = { name };
    const subject = textOf(record.subject);
    if (subject) part.subject = subject;
    if (rawFillBy === 'ai' || rawFillBy === 'manual') part.fill_by = rawFillBy;
    const instruction = textOf(record.instruction);
    if (instruction) part.instruction = instruction;
    parts.push(part);
  }
  if (parts.length < 2) {
    warnings.push(`字段「${fieldName}」的 parts 少于两项，已忽略拆分`);
    return undefined;
  }
  return parts;
}

export interface NormalizeClassificationResult {
  classification: BidTemplateClassification;
  warnings: string[];
}

/**
 * 校验并修复 LLM 返回的分类 JSON：
 *  - positions：过滤缺少必填项/非法 op 的项，丢弃未被字段引用的补充位置；
 *  - removals/headings/repeats/table_expansions：按 C# 契约规范化并去重；
 *  - fields：过滤未知候选与重复引用，补齐 subject/fill_by，同名同身份合并、同身份冲突改名；
 *  - 每个扫描候选必须且只能归入 fields 或 ignored_candidate_ids，漏分类的自动忽略并告警。
 */
export function normalizeTemplateClassification(
  raw: unknown,
  candidates: BidTemplateCandidate[],
  chapters: BidTemplateChapterMeta[] = [],
): NormalizeClassificationResult {
  const warnings: string[] = [];
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const candidateList = candidates.filter((candidate) => String(candidate?.candidate_id || '').trim());
  const candidateMap = new Map(candidateList.map((candidate) => [String(candidate.candidate_id).trim(), candidate]));
  const chapterMap = new Map(chapters.map((chapter) => [String(chapter.id || ''), chapter]));

  // ---- positions ----
  const positions: BidTemplatePosition[] = [];
  const positionById = new Map<string, BidTemplatePosition>();
  for (const item of asRecordArray(source.positions)) {
    const id = textOf(item.id);
    const at = textOf(item.at);
    const rawOp = textOf(item.op).toLowerCase();
    if (!id || !at || !POSITION_OPS.has(rawOp)) {
      warnings.push(`补充位置 ${id || at || '（未知）'} 缺少 id/at 或 op 无效，已忽略`);
      continue;
    }
    const op = rawOp as BidTemplatePosition['op'];
    if (candidateMap.has(id) || positionById.has(id)) {
      warnings.push(`补充位置 ${id} 与已有候选或其它补充位置重复，已忽略`);
      continue;
    }
    const before = typeof item.before === 'string' ? item.before : undefined;
    const after = typeof item.after === 'string' ? item.after : undefined;
    const text = typeof item.text === 'string' ? item.text : undefined;
    const rawOptions = Array.isArray(item.options) ? item.options.map((option) => String(option ?? '')) : undefined;
    if (op === 'insert') {
      if (!before && !after) {
        warnings.push(`补充位置 ${id}（insert）缺少 before 或 after 锚点，已忽略`);
        continue;
      }
      positions.push({ id, at, op, ...(before ? { before } : {}), ...(after ? { after } : {}) });
    } else if (op === 'span') {
      if (!text) {
        warnings.push(`补充位置 ${id}（span）缺少要覆盖的原文 text，已忽略`);
        continue;
      }
      positions.push({ id, at, op, ...(before ? { before } : {}), ...(after ? { after } : {}), text });
    } else if (op === 'choose') {
      const options = rawOptions ? [...new Set(rawOptions.map((option) => option.trim()).filter(Boolean))] : [];
      if (!text || options.length < 2) {
        warnings.push(`补充位置 ${id}（choose）需要 text 与至少两个不重复的 options，已忽略`);
        continue;
      }
      positions.push({ id, at, op, ...(before ? { before } : {}), ...(after ? { after } : {}), text, options });
    } else {
      // attachment / table 只用 at 定位，多余键忽略。
      positions.push({ id, at, op });
    }
    positionById.set(id, positions[positions.length - 1]);
  }

  // ---- removals ----
  const removals: BidTemplateRemoval[] = [];
  const removalKeys = new Set<string>();
  for (const item of asRecordArray(source.removals)) {
    const at = textOf(item.at);
    const text = typeof item.text === 'string' ? item.text : '';
    if (!at || !text) {
      warnings.push(`removals 缺少 at 或 text，已忽略`);
      continue;
    }
    const key = `${at}\u0000${text}`;
    if (removalKeys.has(key)) continue;
    removalKeys.add(key);
    const before = typeof item.before === 'string' ? item.before : undefined;
    const after = typeof item.after === 'string' ? item.after : undefined;
    const rawKind = textOf(item.kind);
    let kind: BidTemplateRemoval['kind'];
    if (rawKind) {
      if (rawKind === 'heading-number') kind = 'heading-number';
      else warnings.push(`removals 不支持 kind「${rawKind}」，已按普通删除处理`);
    }
    removals.push({ at, text, ...(before ? { before } : {}), ...(after ? { after } : {}), ...(kind ? { kind } : {}) });
  }

  // ---- headings ----
  const headings: BidTemplateHeading[] = [];
  const headingChapters = new Set<string>();
  for (const item of asRecordArray(source.headings)) {
    const chapterId = textOf(item.chapter_id);
    if (!chapterId || !chapterMap.has(chapterId)) {
      warnings.push(`headings 指定的章节 ${chapterId || '（空）'} 不在本次抽取范围内，已忽略`);
      continue;
    }
    if (headingChapters.has(chapterId)) {
      warnings.push(`headings 重复指定章节 ${chapterId}，仅保留首次`);
      continue;
    }
    headingChapters.add(chapterId);
    const rawAt = item.at;
    const at = typeof rawAt === 'string' && rawAt.trim() ? rawAt.trim() : null;
    headings.push({ chapter_id: chapterId, at });
  }

  // ---- repeats ----
  const repeats: BidTemplateRepeat[] = [];
  for (const item of asRecordArray(source.repeats)) {
    const entries = asRecordArray(item.entries)
      .map((entry) => {
        const from = textOf(entry.from);
        const to = textOf(entry.to);
        return from ? { from, ...(to ? { to } : {}) } : null;
      })
      .filter((entry): entry is { from: string; to?: string } => Boolean(entry));
    if (entries.length < 2) {
      warnings.push('repeats 每组至少需要两条首末定位号，已忽略不足两条的分组');
      continue;
    }
    repeats.push({ entries });
  }

  // ---- table_expansions ----
  const tableExpansions: BidTemplateTableExpansion[] = [];
  const expandedTables = new Set<string>();
  for (const item of asRecordArray(source.table_expansions)) {
    const tableId = textOf(item.table_id);
    const templateRow = Math.floor(Number(item.template_row));
    const rowCount = Math.floor(Number(item.row_count));
    if (!tableId || !Number.isFinite(templateRow) || templateRow < 1 || !Number.isFinite(rowCount) || rowCount < 1) {
      warnings.push(`table_expansions 项无效（需要 table_id、template_row≥1、row_count≥1），已忽略`);
      continue;
    }
    if (expandedTables.has(tableId)) {
      warnings.push(`table_expansions 重复指定表格 ${tableId}，仅保留首次`);
      continue;
    }
    expandedTables.add(tableId);
    tableExpansions.push({ table_id: tableId, template_row: templateRow, row_count: rowCount });
  }

  // ---- fields ----
  const usedCandidateIds = new Set<string>();
  const pendingFields: BidTemplateFieldGroup[] = [];
  for (const item of asRecordArray(source.fields)) {
    const name = textOf(item.name);
    if (!name) {
      warnings.push('fields 存在缺少 name 的字段，已忽略');
      continue;
    }
    const ids: string[] = [];
    for (const rawId of Array.isArray(item.candidate_ids) ? item.candidate_ids : []) {
      const id = textOf(rawId);
      if (!id) continue;
      if (!candidateMap.has(id) && !positionById.has(id)) {
        warnings.push(`字段「${name}」引用了不存在的候选或补充位置 ${id}，已忽略该引用`);
        continue;
      }
      if (usedCandidateIds.has(id)) {
        warnings.push(`候选 ${id} 被多个字段引用，仅保留首次归类`);
        continue;
      }
      if (ids.includes(id)) continue;
      ids.push(id);
    }
    if (!ids.length) {
      warnings.push(`字段「${name}」没有有效候选位置，已忽略`);
      continue;
    }
    const firstCandidateId = ids.find((id) => candidateMap.has(id));
    const firstCandidate = firstCandidateId ? candidateMap.get(firstCandidateId) : undefined;
    const chapter = firstCandidate?.chapter_id ? chapterMap.get(String(firstCandidate.chapter_id)) : undefined;
    const subject = textOf(item.subject) || cleanFieldName(chapter?.title) || '投标文件';
    const defaultFillBy: BidTemplateFieldGroup['fill_by'] = chapter && chapter.auto_fill === false ? 'manual' : 'ai';
    let fillBy = normalizeFillBy(item.fill_by);
    if (fillBy !== 'ai' && fillBy !== 'manual' && fillBy !== 'rule') {
      if (fillBy) warnings.push(`字段「${name}」的 fill_by「${fillBy}」无效，已改为 ${defaultFillBy}`);
      fillBy = defaultFillBy;
    }
    const instruction = textOf(item.instruction) || undefined;
    let parts = normalizeParts(item.parts, name, warnings);
    if (parts) {
      const allAttachment = ids.every((id) => {
        const candidate = candidateMap.get(id);
        return Boolean(candidate && (candidate.kind === 'attachment-slot' || candidate.kind === 'attachment-note'));
      });
      if (!allAttachment) {
        warnings.push(`字段「${name}」不是附件位置，已忽略 parts 拆分`);
        parts = undefined;
      }
    }
    // rule 只允许出现在规则和页码章节的表格单元格或表格位置；其余情况降级为章节默认填写方式。
    if (fillBy === 'rule') {
      const invalidRule = ids.some((id) => {
        const position = positionById.get(id);
        if (position) return false; // 补充位置是否在表格内由 C# 解析后校验
        const candidate = candidateMap.get(id);
        if (!candidate) return false;
        const candidateChapter = candidate.chapter_id ? chapterMap.get(String(candidate.chapter_id)) : undefined;
        if (candidateChapter?.rule_page !== true) return true;
        return candidate.kind !== 'table-slot' && !candidate.table_id;
      });
      if (invalidRule) {
        warnings.push(`字段「${name}」不在规则和页码章节的表格内，fill_by 已由 rule 改为 ${defaultFillBy}`);
        fillBy = defaultFillBy;
      }
    }
    // table-slot 候选只能由 rule 编制。
    if (fillBy !== 'rule' && ids.some((id) => candidateMap.get(id)?.kind === 'table-slot')) {
      const candidateChapter = firstCandidate?.chapter_id ? chapterMap.get(String(firstCandidate.chapter_id)) : undefined;
      if (candidateChapter?.rule_page === true) {
        warnings.push(`字段「${name}」含表格位置，fill_by 已改为 rule`);
        fillBy = 'rule';
      }
    }
    for (const id of ids) usedCandidateIds.add(id);
    pendingFields.push({
      name,
      subject,
      fill_by: fillBy as BidTemplateFieldGroup['fill_by'],
      candidate_ids: ids,
      ...(instruction ? { instruction } : {}),
      ...(parts ? { parts } : {}),
    });
  }

  // 同名同身份合并 candidate_ids；同名但主体/填写方式/说明/拆分或字段类型不同则改名避免被 C# 拒绝。
  const fields: BidTemplateFieldGroup[] = [];
  const byName = new Map<string, { field: BidTemplateFieldGroup; identity: string; kindSig: string }>();
  const kindSigOf = (field: BidTemplateFieldGroup): string => [...new Set(field.candidate_ids.map((id) =>
    candidateFieldKind(candidateMap.get(id), positionById.get(id))))].sort().join(',');
  for (const field of pendingFields) {
    const identity = fieldIdentity(field);
    const kindSig = kindSigOf(field);
    let targetName = field.name;
    const existing = byName.get(targetName);
    if (existing) {
      if (existing.identity === identity && existing.kindSig === kindSig) {
        existing.field.candidate_ids.push(...field.candidate_ids);
        continue;
      }
      let suffix = 2;
      while (byName.has(`${field.name}（${suffix}）`)) suffix += 1;
      targetName = `${field.name}（${suffix}）`;
      warnings.push(`字段名「${field.name}」重复且主体、填写方式或类型不同，已改名为「${targetName}」`);
    }
    const next = { ...field, name: targetName };
    byName.set(targetName, { field: next, identity, kindSig });
    fields.push(next);
  }

  // 规则表的数据行由程序整行替换：同一数据行中与 rule 字段并存的其他候选必须也是 rule，否则移入 ignored。
  const ruleRows = new Set<string>();
  for (const field of fields) {
    if (field.fill_by !== 'rule') continue;
    for (const id of field.candidate_ids) {
      const candidate = candidateMap.get(id);
      if (candidate?.table_id && candidate.row_number !== undefined && candidate.row_number !== null) {
        ruleRows.add(`${candidate.table_id}#${candidate.row_number}`);
      }
    }
  }
  const ignoredExtra = new Set<string>();
  if (ruleRows.size) {
    for (const field of fields) {
      if (field.fill_by === 'rule') continue;
      const conflicting = field.candidate_ids.filter((id) => {
        const candidate = candidateMap.get(id);
        return Boolean(candidate?.table_id && candidate.row_number !== undefined && candidate.row_number !== null
          && ruleRows.has(`${candidate.table_id}#${candidate.row_number}`));
      });
      if (!conflicting.length) continue;
      field.candidate_ids = field.candidate_ids.filter((id) => !conflicting.includes(id));
      for (const id of conflicting) {
        ignoredExtra.add(id);
        warnings.push(`候选 ${id} 与 rule 字段在同一数据行，已移入 ignored_candidate_ids`);
      }
    }
  }
  const finalFields = fields.filter((field) => field.candidate_ids.length > 0);

  // ---- ignored_candidate_ids 与全覆盖校验 ----
  const ignored = new Set<string>();
  for (const rawId of Array.isArray(source.ignored_candidate_ids) ? source.ignored_candidate_ids : []) {
    const id = textOf(rawId);
    if (!id) continue;
    if (!candidateMap.has(id) && !positionById.has(id)) {
      warnings.push(`ignored_candidate_ids 引用了不存在的候选 ${id}，已忽略`);
      continue;
    }
    if (usedCandidateIds.has(id)) {
      warnings.push(`候选 ${id} 同时出现在 fields 与 ignored_candidate_ids，已按 fields 处理`);
      continue;
    }
    ignored.add(id);
  }
  for (const id of ignoredExtra) {
    ignored.add(id);
  }
  for (const candidate of candidateList) {
    const id = String(candidate.candidate_id).trim();
    if (!usedCandidateIds.has(id) && !ignored.has(id)) {
      ignored.add(id);
      warnings.push(`候选 ${id} 未在分类中覆盖，已自动忽略`);
    }
  }
  // 未被任何字段引用的补充位置直接丢弃（C# 会拒绝“补充位置没有对应字段”）。
  const referencedPositions = positions.filter((position) => usedCandidateIds.has(position.id));
  for (const position of positions) {
    if (!usedCandidateIds.has(position.id)) warnings.push(`补充位置 ${position.id} 未被任何字段引用，已丢弃`);
  }

  const classification: BidTemplateClassification = {
    fields: finalFields,
    ignored_candidate_ids: [...ignored],
    positions: referencedPositions,
    removals,
    headings,
    repeats,
    table_expansions: tableExpansions,
    warnings,
  };
  return { classification, warnings };
}

/** 把按字段写的分类展开为 apply-template-fields 请求体（逐候选字段 + 位置/删除/标题/条目/扩行）。 */
export function expandTemplateClassification(classification: BidTemplateClassification): {
  fields: TemplateFieldSelection[];
  ignored_candidate_ids: string[];
  positions: BidTemplatePosition[];
  removals: BidTemplateRemoval[];
  headings: BidTemplateHeading[];
  repeats: BidTemplateRepeat[];
  table_expansions?: BidTemplateTableExpansion[];
} {
  const fields: TemplateFieldSelection[] = [];
  for (const field of classification.fields) {
    for (const candidateId of field.candidate_ids) {
      fields.push({
        candidate_id: candidateId,
        name: field.name,
        subject: field.subject,
        fill_by: field.fill_by,
        ...(field.instruction ? { instruction: field.instruction } : {}),
        ...(field.parts ? { parts: field.parts } : {}),
      });
    }
  }
  return {
    fields,
    ignored_candidate_ids: [...classification.ignored_candidate_ids],
    positions: classification.positions,
    removals: classification.removals,
    headings: classification.headings,
    repeats: classification.repeats,
    ...(classification.table_expansions.length ? { table_expansions: classification.table_expansions } : {}),
  };
}

/** 分类里是否有任何可写入的槽位/清理内容（决定是否需要调用 apply-template-fields）。 */
export function hasClassificationContent(classification: BidTemplateClassification): boolean {
  return Boolean(
    classification.fields.length
    || classification.positions.length
    || classification.removals.length
    || classification.headings.length
    || classification.repeats.length
    || classification.table_expansions.length,
  );
}

/**
 * 合并多组（按章节拆组）分类：同名同身份字段合并 candidate_ids，不同身份改名；
 * 补充位置 id 冲突时改名并同步字段引用。
 */
export function mergeTemplateClassifications(list: BidTemplateClassification[]): BidTemplateClassification {
  const merged: BidTemplateClassification = {
    fields: [],
    ignored_candidate_ids: [],
    positions: [],
    removals: [],
    headings: [],
    repeats: [],
    table_expansions: [],
    warnings: [],
  };
  const ignored = new Set<string>();
  const removalKeys = new Set<string>();
  const headingChapters = new Set<string>();
  const expandedTables = new Set<string>();
  const positionIds = new Set<string>();
  const byName = new Map<string, { field: BidTemplateFieldGroup; identity: string; kindSig: string }>();

  for (const item of list) {
    merged.warnings.push(...item.warnings);
    // 位置 id 冲突时重命名并记录映射，稍后同步字段 candidate_ids。
    const idMap = new Map<string, string>();
    for (const position of item.positions) {
      let id = position.id;
      if (positionIds.has(id)) {
        let suffix = 2;
        while (positionIds.has(`${position.id}_${suffix}`)) suffix += 1;
        id = `${position.id}_${suffix}`;
        idMap.set(position.id, id);
        merged.warnings.push(`补充位置 ${position.id} 在多组中重复，已改名为 ${id}`);
      }
      positionIds.add(id);
      merged.positions.push({ ...position, id });
    }
    for (const field of item.fields) {
      const candidateIds = field.candidate_ids.map((id) => idMap.get(id) || id);
      const identity = fieldIdentity(field);
      const positionById = new Map(merged.positions.map((position) => [position.id, position]));
      const kindSig = candidateIds
        .map((id) => (positionById.has(id) ? candidateFieldKind(undefined, positionById.get(id)) : 'candidate'))
        .join(',');
      let targetName = field.name;
      const existing = byName.get(targetName);
      if (existing) {
        if (existing.identity === identity && existing.kindSig === kindSig) {
          existing.field.candidate_ids.push(...candidateIds);
          continue;
        }
        let suffix = 2;
        while (byName.has(`${field.name}（${suffix}）`)) suffix += 1;
        targetName = `${field.name}（${suffix}）`;
        merged.warnings.push(`字段名「${field.name}」跨组重复且含义不同，已改名为「${targetName}」`);
      }
      const next = { ...field, name: targetName, candidate_ids: candidateIds };
      byName.set(targetName, { field: next, identity, kindSig });
      merged.fields.push(next);
    }
    for (const id of item.ignored_candidate_ids) {
      if (!ignored.has(id)) {
        ignored.add(id);
        merged.ignored_candidate_ids.push(id);
      }
    }
    for (const removal of item.removals) {
      const key = `${removal.at}\u0000${removal.text}`;
      if (removalKeys.has(key)) continue;
      removalKeys.add(key);
      merged.removals.push(removal);
    }
    for (const heading of item.headings) {
      if (headingChapters.has(heading.chapter_id)) continue;
      headingChapters.add(heading.chapter_id);
      merged.headings.push(heading);
    }
    for (const repeat of item.repeats) {
      merged.repeats.push(repeat);
    }
    for (const expansion of item.table_expansions) {
      if (expandedTables.has(expansion.table_id)) continue;
      expandedTables.add(expansion.table_id);
      merged.table_expansions.push(expansion);
    }
  }
  return merged;
}

/** 把模版正文按章节拆成块，并按字符上限合并为若干组（每组独立调用一次 AI）。 */
export function groupTemplateBlocks(
  templateText: string,
  chapters: BidTemplateChapterMeta[],
  maxChars = MAX_GROUP_CHARS,
): Array<{ chapterIds: string[]; text: string }> {
  const blocks = splitTemplateTextByChapter(templateText);
  if (!blocks.length) {
    return [{ chapterIds: chapters.map((chapter) => String(chapter.id || '')).filter(Boolean), text: templateText }];
  }
  const groups: Array<{ chapterIds: string[]; text: string }> = [];
  let current: { chapterIds: string[]; text: string } | null = null;
  for (const block of blocks) {
    if (current && current.text.length + block.text.length > maxChars) {
      groups.push(current);
      current = null;
    }
    if (!current) current = { chapterIds: [], text: '' };
    if (block.chapterId && !current.chapterIds.includes(block.chapterId)) current.chapterIds.push(block.chapterId);
    current.text += block.text;
  }
  if (current) groups.push(current);
  return groups;
}

export interface ClassifyBidTemplateInput {
  templateText: string;
  candidates: BidTemplateCandidate[];
  chapters: BidTemplateChapterMeta[];
  context?: BidTemplatePromptContext;
  /** 调用 AI 的 JSON 接口（Web 端为 ai.requestJson 包装）；缺省时直接用本地确定性分类。 */
  requestJson?: (request: Record<string, unknown>) => Promise<unknown>;
  logTitle?: string;
}

export interface ClassifyBidTemplateResult {
  classification: BidTemplateClassification;
  source: 'ai' | 'local' | 'none';
  warnings: string[];
  /** 成功调用 AI 的分组数。 */
  aiGroups: number;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('AI 返回内容不是 JSON 对象');
  }
  throw new Error('AI 返回内容不是 JSON 对象');
}

/**
 * 商务模板字段分类总入口：
 *  - 有 AI 时按章节分组通读模版正文，输出槽位分类 JSON → 规范化修复 → 合并；
 *  - 某组 AI 失败时该组回退本地确定性分类，并记录告警；
 *  - 无 AI 或模版正文为空时直接返回本地确定性分类。
 */
export async function classifyBidTemplate(input: ClassifyBidTemplateInput): Promise<ClassifyBidTemplateResult> {
  const { templateText, candidates, chapters, context, requestJson } = input;
  const local = buildLocalClassification(candidates, chapters);
  if (!requestJson || !String(templateText || '').trim()) {
    return { classification: local, source: candidates.length ? 'local' : 'none', warnings: local.warnings, aiGroups: 0 };
  }

  const groups = groupTemplateBlocks(templateText, chapters);
  if (!groups.length) {
    return { classification: local, source: candidates.length ? 'local' : 'none', warnings: local.warnings, aiGroups: 0 };
  }
  const chapterIds = new Set(chapters.map((chapter) => String(chapter.id || '')).filter(Boolean));
  const groupedCandidates = new Set<string>();
  for (const group of groups) {
    for (const chapterId of group.chapterIds) groupedCandidates.add(chapterId);
  }
  // 没有 chapter_id 或章节不在本次范围里的候选统一并入第一组，避免遗漏。
  const orphanCandidates = candidates.filter((candidate) => {
    const chapterId = String(candidate.chapter_id || '').trim();
    return !chapterId || !chapterIds.has(chapterId) || !groupedCandidates.has(chapterId);
  });

  const warnings: string[] = [];
  const parts: BidTemplateClassification[] = [];
  let aiGroups = 0;
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    const groupChapterIds = new Set(group.chapterIds);
    const groupChapters = chapters.filter((chapter) => groupChapterIds.has(String(chapter.id || '')));
    const groupCandidates = candidates.filter((candidate) => {
      const chapterId = String(candidate.chapter_id || '').trim();
      if (chapterId && groupChapterIds.has(chapterId)) return true;
      return index === 0 && orphanCandidates.includes(candidate);
    });
    const messages = buildBidTemplateClassificationMessages({
      templateText: group.text,
      candidates: groupCandidates,
      chapters: groupChapters,
      context,
      groupIndex: index + 1,
      groupCount: groups.length,
    });
    try {
      const raw = await requestJson({
        messages,
        temperature: 0.1,
        logTitle: `${input.logTitle || '商务模板字段分类'}${groups.length > 1 ? `-第${index + 1}组` : ''}`,
      });
      const normalized = normalizeTemplateClassification(parseJsonObject(raw), groupCandidates, groupChapters);
      warnings.push(...normalized.warnings);
      parts.push(normalized.classification);
      aiGroups += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`AI 语义分类失败（第 ${index + 1}/${groups.length} 组）：${message}；该组已回退本地规则分类`);
      const fallback = buildLocalClassification(groupCandidates, groupChapters);
      warnings.push(...fallback.warnings);
      parts.push(fallback);
    }
  }
  const classification = mergeTemplateClassifications(parts);
  // 合并后补充去重告警。
  return {
    classification,
    source: aiGroups > 0 ? 'ai' : 'local',
    warnings: [...warnings, ...classification.warnings],
    aiGroups,
  };
}

export interface RepairBidTemplateClassificationInput {
  templateText: string;
  candidates: BidTemplateCandidate[];
  chapters: BidTemplateChapterMeta[];
  /** 上一轮合并后的完整分类（已被 apply-template-fields 拒绝）。 */
  previous: BidTemplateClassification;
  /** C# apply-template-fields 返回的校验错误，原样回传 AI 作为修复依据。 */
  error: string;
  context?: BidTemplatePromptContext;
  requestJson: (request: Record<string, unknown>) => Promise<unknown>;
  /** 第几轮修复（1 起）。 */
  round: number;
  logTitle?: string;
}

/**
 * AI 分类多轮修复：把 Open XML 助手的校验错误与上一轮完整分类回传 AI，要求重新输出整份分类 JSON。
 * 返回规范化后的分类；调用方负责再次 apply-template-fields，失败可继续下一轮或回退本地分类。
 */
export async function repairBidTemplateClassification(
  input: RepairBidTemplateClassificationInput,
): Promise<{ classification: BidTemplateClassification; warnings: string[] }> {
  const baseMessages = buildBidTemplateClassificationMessages({
    templateText: input.templateText,
    candidates: input.candidates,
    chapters: input.chapters,
    context: input.context,
  });
  const repairInstruction = [
    '上一次输出的槽位分类被 Open XML 助手校验拒绝，请修正后重新输出完整的槽位分类 JSON。',
    `校验错误：${String(input.error || '').trim() || '未知校验错误'}`,
    '',
    '上一次分类结果（JSON）：',
    '```json',
    JSON.stringify(input.previous, null, 2),
    '```',
    '',
    '修正要求：',
    '1. 必须重新输出完整对象：fields、ignored_candidate_ids、positions、removals、headings、repeats、table_expansions；',
    '2. 每个扫描候选必须且只能归入 fields 或 ignored_candidate_ids，不得遗漏或重复；',
    '3. fill_by="rule" 只能用于 rule_page 章节的表格单元格或表格位置；table-slot 候选只能是 rule；',
    '4. positions 的 id 不得与候选 id 冲突，且必须被某个字段引用；',
    '5. 同名字段的 subject/fill_by/instruction 必须一致且类型一致；parts 仅用于附件位置且至少两项不重名；',
    '6. 只输出 JSON 对象，不要 Markdown 围栏、解释或前后缀。',
  ].join('\n');
  const raw = await input.requestJson({
    messages: [...baseMessages, { role: 'user', content: repairInstruction }],
    temperature: 0.1,
    logTitle: `${input.logTitle || '商务模板字段分类'}-修复第${input.round}轮`,
  });
  const normalized = normalizeTemplateClassification(parseJsonObject(raw), input.candidates, input.chapters);
  return { classification: normalized.classification, warnings: normalized.warnings };
}
