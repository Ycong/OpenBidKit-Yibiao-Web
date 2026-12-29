// 商务模板规则表 AI 自动编制（Web 简化版）。
// 从 read-template-layout 的版式中找出含 fill_by="rule" 字段的规则表（清单表）与 kind="table" 的表格位置（slot），
// 组装提示词让 AI 输出逐行单元格 / 新建表 / 未决项，再规范化为 fill-template-fields 的 rule_tables。
// 与桌面 rulePageRule.cjs 的差异：单轮 AI（可含 requestJson 内置重试），不做多阶段 Agent 校验与多轮工具修复；
// 页码范围由 AI 用 {{YBPAGE:节点ID}} / {{YBPAGE:节点ID|text}} 标记，交整本导出替换为真实页码。
import type { BidTemplateRuleTableFill } from './bidTemplate';
import type { TemplateLayoutFile } from '../openxml/service';
import { buildRuleTableCompileGuide } from './bidTemplateGuides';

export interface RuleTableLayoutField {
  id: string;
  name: string;
  kind?: string;
  fill_by?: string;
  subject?: string;
  section?: string;
  instruction?: string;
  context?: string;
}

export interface RuleTableSpecCell {
  column: number;
  text: string;
  rule_field_id?: string;
  rule_field_name?: string;
}

export interface RuleTableSpec {
  table_id: string;
  title: string;
  section: string;
  row_count: number;
  grid_columns: number;
  field_ids: string[];
  rows: Array<{ row: number; cells: RuleTableSpecCell[] }>;
}

export interface RuleSlotSpec {
  slot: string;
  title: string;
  section: string;
  name: string;
  instruction?: string;
  context?: string;
}

export interface RuleTableSpecs {
  tables: RuleTableSpec[];
  slots: RuleSlotSpec[];
}

export interface RuleTableGenerationContext {
  projectOverview?: string;
  responseFileRequirements?: string;
  bidAnalysisTasks?: Record<string, { label?: string; status?: string; content?: string }>;
  globalFacts?: Array<{ title?: string; content?: string }>;
  outline?: Array<Record<string, unknown>>;
  tenderMarkdown?: string;
  /** 资信库事实（公司信息/资质/员工/业绩）文本，供规则表核验证明材料与页码真实性。 */
  credentialFacts?: string;
  /** 资信库可用证据图片清单（分类/记录/文件标签），缺失对应证据时登记 unresolved。 */
  credentialImages?: string;
}

export interface NormalizedRuleTableGeneration {
  ruleTables: BidTemplateRuleTableFill[];
  unresolved: Array<{ table_id?: string; slot?: string; row?: number; column?: string; reason: string }>;
  warnings: string[];
  tableCount: number;
  rowCount: number;
}

type LayoutBlock = Record<string, unknown>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function textOf(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

/** 与前端 collectRuleTables 同一口径：收集含规则字段的清单表结构与 table-slot 规格。 */
export function collectRuleTableSpecs(layout: TemplateLayoutFile, fields: RuleTableLayoutField[]): RuleTableSpecs {
  const ruleFields = fields.filter((field) => field.fill_by === 'rule');
  const ruleFieldIds = new Set(ruleFields.map((field) => field.id));
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const tables: RuleTableSpec[] = [];

  const collectCellContent = (blocks: LayoutBlock[], textParts: string[], fieldParts: Array<{ id: string; name: string }>) => {
    for (const block of blocks) {
      const type = textOf(block.type);
      if (type === 'paragraph') {
        if (block.label) textParts.push(String(block.label));
        const segments = Array.isArray(block.segments) ? block.segments as LayoutBlock[] : [];
        for (const segment of segments) {
          const fieldId = textOf(segment.field_id);
          if (fieldId) {
            const field = fieldsById.get(fieldId);
            if (ruleFieldIds.has(fieldId)) fieldParts.push({ id: fieldId, name: field?.name || fieldId });
            else textParts.push(`〔${field?.name || fieldId}〕`);
          } else if (segment.break) {
            textParts.push('\n');
          } else if (segment.tab) {
            textParts.push('\t');
          } else if (segment.text) {
            textParts.push(String(segment.text));
          }
        }
      } else if (type === 'field' && block.field_id) {
        const fieldId = String(block.field_id);
        if (ruleFieldIds.has(fieldId)) fieldParts.push({ id: fieldId, name: fieldsById.get(fieldId)?.name || fieldId });
        else textParts.push(`〔${fieldsById.get(fieldId)?.name || fieldId}〕`);
        if (Array.isArray(block.blocks)) collectCellContent(block.blocks as LayoutBlock[], textParts, fieldParts);
      } else if (type === 'table') {
        const rows = Array.isArray(block.rows) ? block.rows as Array<{ cells?: LayoutBlock[] }> : [];
        for (const row of rows) {
          for (const cell of row.cells || []) {
            if (Array.isArray(cell.blocks)) collectCellContent(cell.blocks as LayoutBlock[], textParts, fieldParts);
          }
        }
      }
    }
  };

  const collect = (blocks: LayoutBlock[]) => {
    for (const block of blocks) {
      const type = textOf(block.type);
      if (type === 'field' && Array.isArray(block.blocks)) {
        collect(block.blocks as LayoutBlock[]);
        continue;
      }
      if (type !== 'table') continue;
      const rawColumns = Array.isArray(block.columns) ? block.columns as unknown[] : [];
      let gridColumns = rawColumns.length;
      const rows: RuleTableSpec['rows'] = [];
      const tableFieldIds: string[] = [];
      const rowSpecs = Array.isArray(block.rows) ? block.rows as Array<{ cells?: LayoutBlock[] }> : [];
      for (const [rowIndex, row] of rowSpecs.entries()) {
        let runningColumn = 0;
        const cells: RuleTableSpecCell[] = [];
        for (const cell of row.cells || []) {
          const column = typeof cell.column === 'number' ? cell.column : runningColumn;
          const span = Math.max(1, Number(cell.col_span || 1));
          runningColumn = column + span;
          gridColumns = Math.max(gridColumns, runningColumn);
          const textParts: string[] = [];
          const fieldParts: Array<{ id: string; name: string }> = [];
          if (Array.isArray(cell.blocks)) collectCellContent(cell.blocks as LayoutBlock[], textParts, fieldParts);
          const text = textParts.join('').trim();
          if (fieldParts.length) {
            // 一个单元格通常只有一个字段；若多个，取第一个作为该格规则字段，其余写入文本占位便于 AI 识别。
            const [primary, ...rest] = fieldParts;
            if (!tableFieldIds.includes(primary.id)) tableFieldIds.push(primary.id);
            for (const extra of rest) if (!tableFieldIds.includes(extra.id)) tableFieldIds.push(extra.id);
            cells.push({
              column,
              text: text + rest.map((item) => `〔${item.name}〕`).join(''),
              rule_field_id: primary.id,
              rule_field_name: primary.name,
            });
          } else {
            cells.push({ column, text });
          }
        }
        rows.push({ row: rowIndex + 1, cells });
      }
      if (!tableFieldIds.length) continue;
      const firstField = fieldsById.get(tableFieldIds[0]);
      const tableId = `T${tables.length + 1}`;
      tables.push({
        table_id: tableId,
        title: (firstField?.section || firstField?.subject || '规则和页码表').trim(),
        section: (firstField?.subject || firstField?.section || '').trim(),
        row_count: rows.length,
        grid_columns: Math.max(1, gridColumns),
        field_ids: tableFieldIds,
        rows,
      });
    }
  };
  collect((layout.blocks || []) as LayoutBlock[]);

  const slots: RuleSlotSpec[] = [];
  for (const field of ruleFields) {
    if (textOf(field.kind) !== 'table') continue;
    slots.push({
      slot: field.id,
      title: field.section || field.subject || field.name,
      section: field.subject || field.section || '',
      name: field.name,
      ...(field.instruction ? { instruction: field.instruction } : {}),
      ...(field.context ? { context: field.context } : {}),
    });
  }
  return { tables, slots };
}

function truncate(text: string, limit: number): string {
  const value = String(text || '').trim();
  return value.length > limit ? `${value.slice(0, limit)}\n…（已截断）` : value;
}

function formatOutline(items: Array<Record<string, unknown>>, prefix: string, lines: string[]): string[] {
  let index = 0;
  for (const item of items || []) {
    index += 1;
    const number = prefix ? `${prefix}.${index}` : String(index);
    const title = textOf(item.title) || '未命名章节';
    const mode = textOf(item.contentMode ?? item.content_mode);
    const id = textOf(item.id);
    lines.push(`${'  '.repeat(number.split('.').length - 1)}${number}. ${title}${mode ? `（${mode}）` : ''}  [节点ID: ${id}]`);
    const children = Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : [];
    if (children.length) formatOutline(children, number, lines);
  }
  return lines;
}

function buildContextText(context: RuleTableGenerationContext): string {
  const parts: string[] = [];
  if (context.projectOverview?.trim()) parts.push(`【项目概述】\n${truncate(context.projectOverview, 3000)}`);
  if (context.responseFileRequirements?.trim()) parts.push(`【响应文件要求】\n${truncate(context.responseFileRequirements, 4000)}`);

  const analysisLines: string[] = [];
  for (const task of Object.values(context.bidAnalysisTasks || {})) {
    if (task?.status && task.status !== 'success') continue;
    const content = String(task?.content || '').trim();
    if (!content) continue;
    analysisLines.push(`### ${task?.label || '招标分析'}\n${truncate(content, 6000)}`);
  }
  if (analysisLines.length) parts.push(`【招标分析】\n${analysisLines.join('\n\n')}`);

  const factLines = (context.globalFacts || [])
    .map((group) => {
      const content = String(group?.content || '').trim();
      return content ? `### ${String(group?.title || '全局事实').trim()}\n${truncate(content, 4000)}` : '';
    })
    .filter(Boolean);
  if (factLines.length) parts.push(`【全局事实】\n${factLines.join('\n\n')}`);

  if (context.tenderMarkdown?.trim()) {
    parts.push(`【招标文件原文（节选）】\n${truncate(context.tenderMarkdown, 12000)}`);
  }
  if (context.credentialFacts?.trim()) {
    parts.push(`【企业资信库事实（证明材料与人员/业绩只能引用这些真实记录）】\n${truncate(context.credentialFacts, 6000)}`);
  }
  if (context.credentialImages?.trim()) {
    parts.push(`【企业资信库证据图片清单（实际可用的证书/报告/证明图片；清单中没有的证明材料不得编造，页码格登记 unresolved）】\n${truncate(context.credentialImages, 5000)}`);
  }
  const outlineLines = formatOutline(context.outline || [], '', []);
  if (outlineLines.length) parts.push(`【投标文件目录（含节点ID）】\n${truncate(outlineLines.join('\n'), 4000)}`);
  return parts.join('\n\n');
}

/** 构造规则表自动编制的对话消息（system + user）。 */
export function buildRuleTableGenerationMessages(input: { specs: RuleTableSpecs; context: RuleTableGenerationContext }): Array<{ role: 'system' | 'user'; content: string }> {
  const { specs, context } = input;
  const specJson = JSON.stringify({ tables: specs.tables, slots: specs.slots }, null, 2);
  const contextText = buildContextText(context);
  const rules = [
    '你是投标文件“规则和页码”编制专家。请通读项目资料与招标文件节选，为待编制规则表逐条填写应答内容、页码引用或新建表格。',
    '',
    '【输入说明：待编制规则表规格】',
    specJson,
    '- tables 中的 T1…Tn 是模板中已有清单表。rows[].row 为从 1 起的原表行号；cells[].column 为从 0 起的网格列号，cells[].text 是印在原表上的文字；rule_field_id 表示该格是可填写的规则格。',
    '- slots 是模板中需要整表新建的表格位置（kind=table 的字段），由你给出列与数据行。',
    '- 目录条目后的“节点ID”是整本导出时页码锚点使用的真实节点 ID，不要改写或编造。',
    '',
    '【编制要求】',
    '1. 只输出 JSON 对象，不要输出 Markdown 代码块围栏、解释或注释。结构固定为：',
    '{',
    '  "tables": [',
    '    { "table_id": "T1", "rows": [',
    '        { "from": 2, "values": { "2": "完全满足……" } },',
    '        { "like": 2, "values": { "0": "3", "1": "新增评分项", "2": "完全满足……", "3": "{{YBPAGE:节点ID}}" } }',
    '    ] }',
    '  ],',
    '  "slots": [',
    '    { "slot": "f0007", "columns": ["序号", "评审因素", "响应说明", "页码"],',
    '      "rows": [ { "values": ["1", "……", "……", "{{YBPAGE:节点ID|text}}"] }, { "group": "分组标题" } ] }',
    '  ],',
    '  "unresolved": [ { "table_id": "T1", "row": 2, "column": "页码", "reason": "资信库暂无对应证明材料" } ]',
    '}',
    '2. 清单表原地填写必须用 from（行号），values 的键是 0 起的网格列号；只能给该行有 rule_field_id 的规则格赋值，绝不能改写原表印好的序号、条款、评分标准等非规则格文字。',
    '3. 需要补充原表没有的行时用 like（照哪一行新增，1 起行号）；values 的键是 0 起的网格列号，必须补齐新增行需要的全部列（序号、条款、应答、页码等），避免留空。原地填写的 from 行号必须递增。',
    '4. 每个 tables 的 table_id 必须来自规格；规格中的表应尽量都出现在输出中（无内容可填时 rows 可为空数组）。',
    '5. 新建表（slots）必须给出 columns（至少 2 列）和 rows；数据行写 values（长度与 columns 相同，按列顺序），分组行写 group。表格内容须逐条对应招标要求，不得只写“详见招标文件”。',
    '6. 页码引用只能写 {{YBPAGE:节点ID}}（显示页码数字）或 {{YBPAGE:节点ID|text}}（显示“第N页”）；多页写多个独立标记并用顿号连接；节点ID只能取目录中真实存在的 ID，严禁编造固定页码数字。',
    '7. 严禁编造资质、证书、业绩、人员、检测报告或报价。缺少依据的单元格写【待填写：原因】，并在 unresolved 中登记 table_id/slot、行号或列名与原因。',
    '8. 应答文字以投标人确定性承诺口吻编写；不要照抄“包括但不限于、推荐品牌、须提供”等招标提问口吻；涉及具体产品时，只有在资料给出品牌型号时才写具体品牌型号，否则写待填写。',
    '9. 逐条覆盖招标文件中的评分项、资格项或技术/商务条款，按原文顺序，不遗漏、不合并；资料中没有可提取的条款时不要输出空壳数据行，并在 unresolved 说明。',
    '',
    buildRuleTableCompileGuide(),
  ].join('\n');
  const user = [
    '请编制当前商务模板中全部规则表（清单表逐行填写/补行，表格位置新建整表）。',
    '',
    '【项目资料】',
    contextText || '（暂无项目资料）',
    '',
    '【输出要求】',
    rules,
  ].join('\n');
  return [
    {
      role: 'system',
      content: '你是专业的投标文件规则和页码编制专家，严格依据给定项目资料、招标文件与模板规格输出规则表 JSON，不编造任何资质、业绩、人员、报价或固定页码。',
    },
    { role: 'user', content: user },
  ];
}

/** 回填 Word 被 C# 校验拒绝时，把错误和上一轮输出追加给 AI，要求修正后重出完整 JSON。 */
export function buildRuleTableRepairMessages(input: {
  specs: RuleTableSpecs;
  context: RuleTableGenerationContext;
  previousRaw: unknown;
  error: string;
}): Array<{ role: 'system' | 'assistant' | 'user'; content: string }> {
  const base = buildRuleTableGenerationMessages({ specs: input.specs, context: input.context });
  const previous = typeof input.previousRaw === 'string' ? input.previousRaw : JSON.stringify(input.previousRaw);
  const errorText = String(input.error || '未知校验错误').slice(0, 4000);
  return [
    ...base,
    { role: 'assistant', content: previous.slice(0, 60000) },
    {
      role: 'user',
      content: [
        '上一轮规则表 JSON 在回填 Word 时被 Open XML 校验拒绝，错误信息如下：',
        errorText,
        '',
        '请针对错误修正后，重新输出完整、严格符合前述结构的 JSON 对象（tables / slots / unresolved），不要只输出差异片段或解释文字。',
      ].join('\n'),
    },
  ];
}

export interface GenerateRuleTablesWithRepairInput {
  specs: RuleTableSpecs;
  context: RuleTableGenerationContext;
  requestJson: (request: Record<string, unknown>) => Promise<unknown>;
  /** 调用 fill-template-fields 回填 Word；失败抛错即触发 AI 修复。 */
  fill: (ruleTables: BidTemplateRuleTableFill[]) => Promise<void>;
  maxRepairRounds?: number;
}

export type GenerateRuleTablesWithRepairResult = NormalizedRuleTableGeneration & { repairRounds: number };

/** 规则表生成 + C# 回填校验失败时最多 N 轮回传修复（对齐桌面规则表多轮校验修复）。 */
export async function generateRuleTablesWithRepair(
  input: GenerateRuleTablesWithRepairInput,
): Promise<GenerateRuleTablesWithRepairResult> {
  const maxRepairRounds = Math.max(0, Math.min(3, input.maxRepairRounds ?? 2));
  let raw = await input.requestJson({
    messages: buildRuleTableGenerationMessages({ specs: input.specs, context: input.context }),
    temperature: 0.2,
    logTitle: '商务模板规则表编制',
  });
  let normalized = normalizeRuleTableGeneration(raw, input.specs);
  if (!normalized.ruleTables.length) {
    const detail = normalized.warnings.length ? `：${normalized.warnings.slice(0, 3).join('；')}` : '';
    throw new Error(`AI 未生成可用的规则表${detail}`);
  }
  let repairRounds = 0;
  for (;;) {
    try {
      await input.fill(normalized.ruleTables);
      return { ...normalized, repairRounds };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (repairRounds >= maxRepairRounds) {
        throw new Error(`规则表回填 Word 校验失败（已尝试 AI 修复 ${repairRounds} 轮）：${message}`);
      }
      repairRounds += 1;
      raw = await input.requestJson({
        messages: buildRuleTableRepairMessages({
          specs: input.specs,
          context: input.context,
          previousRaw: raw,
          error: message,
        }),
        temperature: 0.2,
        logTitle: `商务模板规则表编制-校验修复第${repairRounds}轮`,
      });
      normalized = normalizeRuleTableGeneration(raw, input.specs);
      if (!normalized.ruleTables.length) {
        const detail = normalized.warnings.length ? `：${normalized.warnings.slice(0, 3).join('；')}` : '';
        throw new Error(`AI 修复后仍未生成可用规则表${detail}`);
      }
    }
  }
}

function resolveAiObject(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof value === 'string') {
    let text = value.trim();
    const fenced = text.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n```\s*$/);
    if (fenced) text = fenced[1].trim();
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error('AI 返回的规则表结果不是有效 JSON。');
    }
  }
  const object = asRecord(value);
  if (!object) throw new Error('AI 返回的规则表结果不是 JSON 对象。');
  return object;
}

/** 把 AI 输出规范化为 rule_tables（C# RuleTableWriter 契约），过滤无效行列并收集未决项与警告。 */
export function normalizeRuleTableGeneration(raw: unknown, specs: RuleTableSpecs): NormalizedRuleTableGeneration {
  const object = resolveAiObject(raw);
  const warnings: string[] = [];
  const ruleTables: BidTemplateRuleTableFill[] = [];
  const unresolved: NormalizedRuleTableGeneration['unresolved'] = [];
  const tableById = new Map(specs.tables.map((table) => [table.table_id, table]));
  const slotById = new Map(specs.slots.map((slot) => [slot.slot, slot]));

  const rawTables = Array.isArray(object.tables) ? object.tables : [];
  for (const item of rawTables) {
    const record = asRecord(item);
    if (!record) continue;
    const tableId = textOf(record.table_id);
    const spec = tableById.get(tableId);
    if (!spec) {
      warnings.push(`AI 输出了未知规则表 ${tableId || '（空）'}，已忽略。`);
      continue;
    }
    const rows: BidTemplateRuleTableFill['rows'] = [];
    let lastFrom = 0;
    const rawRows = Array.isArray(record.rows) ? record.rows : [];
    for (const rawRow of rawRows) {
      const row = asRecord(rawRow);
      if (!row) continue;
      const hasFrom = row.from !== undefined && row.from !== null;
      const hasLike = row.like !== undefined && row.like !== null;
      if (hasFrom === hasLike) {
        warnings.push(`规则表 ${tableId} 存在缺少 from/like 或同时给出两者的行，已忽略。`);
        continue;
      }
      const index = Number(hasFrom ? row.from : row.like);
      if (!Number.isInteger(index) || index < 1 || index > spec.row_count) {
        warnings.push(`规则表 ${tableId} 引用了不存在的第 ${String(hasFrom ? row.from : row.like)} 行，已忽略。`);
        continue;
      }
      const specRow = spec.rows[index - 1];
      const ruleColumns = new Set((specRow?.cells || []).filter((cell) => cell.rule_field_id).map((cell) => cell.column));
      const values = asRecord(row.values) || {};
      const cells: Array<{ column: number; value: string }> = [];
      for (const [key, rawValue] of Object.entries(values)) {
        const column = Number(key);
        if (!Number.isInteger(column) || column < 0 || column >= spec.grid_columns) {
          warnings.push(`规则表 ${tableId} 第 ${index} 行的列号 ${key} 超出网格列范围，已忽略。`);
          continue;
        }
        const value = typeof rawValue === 'string' ? rawValue.trim() : rawValue === undefined || rawValue === null ? '' : String(rawValue).trim();
        if (!value) continue;
        if (hasFrom && !ruleColumns.has(column)) {
          warnings.push(`规则表 ${tableId} 第 ${index} 行第 ${column + 1} 列不是规则格，原地填写已忽略该值。`);
          continue;
        }
        cells.push({ column, value });
      }
      if (!cells.length) continue;
      if (hasFrom) {
        if (index <= lastFrom) {
          warnings.push(`规则表 ${tableId} 的原地填写行号未递增（第 ${index} 行），已忽略该行。`);
          continue;
        }
        lastFrom = index;
        rows.push({ from: index, cells });
      } else {
        rows.push({ like: index, cells });
      }
    }
    if (rows.length) {
      ruleTables.push({ field_ids: spec.field_ids, rows });
    }
  }

  const rawSlots = Array.isArray(object.slots) ? object.slots : [];
  for (const item of rawSlots) {
    const record = asRecord(item);
    if (!record) continue;
    const slotId = textOf(record.slot);
    const spec = slotById.get(slotId);
    if (!spec) {
      warnings.push(`AI 输出了未知表格位置 ${slotId || '（空）'}，已忽略。`);
      continue;
    }
    const columns = (Array.isArray(record.columns) ? record.columns : []).map((entry) => textOf(entry)).filter(Boolean);
    if (columns.length < 2) {
      warnings.push(`表格位置 ${slotId}（${spec.title}）缺少至少 2 列，已忽略。`);
      continue;
    }
    const rows: Array<{ group?: string; values?: string[] }> = [];
    for (const rawRow of Array.isArray(record.rows) ? record.rows : []) {
      const row = asRecord(rawRow);
      if (!row) continue;
      const group = textOf(row.group);
      if (group) {
        rows.push({ group });
        continue;
      }
      const values = Array.isArray(row.values) ? row.values.map((entry) => textOf(entry)) : [];
      if (!values.length) continue;
      if (values.length !== columns.length) {
        warnings.push(`表格位置 ${slotId}（${spec.title}）有一行有 ${values.length} 格，与 ${columns.length} 列不一致，已补齐/截断。`);
      }
      const fitted = columns.map((_, index) => values[index] ?? '');
      rows.push({ values: fitted });
    }
    if (rows.length) {
      ruleTables.push({ slot: slotId, columns, rows });
    } else {
      warnings.push(`表格位置 ${slotId}（${spec.title}）未生成数据行。`);
    }
  }

  for (const item of Array.isArray(object.unresolved) ? object.unresolved : []) {
    const record = asRecord(item);
    if (!record) continue;
    const reason = textOf(record.reason) || '待补充';
    const entry: NormalizedRuleTableGeneration['unresolved'][number] = { reason };
    const tableId = textOf(record.table_id);
    const slotId = textOf(record.slot);
    if (tableId) entry.table_id = tableId;
    if (slotId) entry.slot = slotId;
    if (record.row !== undefined && record.row !== null && Number.isFinite(Number(record.row))) entry.row = Number(record.row);
    const column = textOf(record.column);
    if (column) entry.column = column;
    unresolved.push(entry);
  }
  for (const spec of specs.tables) {
    if (!ruleTables.some((table) => (table.field_ids || []).some((id) => spec.field_ids.includes(id)))) {
      warnings.push(`规则表 ${spec.table_id}（${spec.title}）未在 AI 输出中生成内容。`);
    }
  }
  const listCount = ruleTables.filter((table) => !table.slot).length;
  const slotCount = ruleTables.filter((table) => table.slot).length;
  const rowCount = ruleTables.reduce((sum, table) => sum + (table.rows?.length || 0), 0);
  return { ruleTables, unresolved, warnings, tableCount: listCount + slotCount, rowCount };
}
