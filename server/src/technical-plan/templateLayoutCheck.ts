// 商务模板版式校验（纯逻辑）：
//  - 字段定义 ↔ read-template-layout 字段槽位（缺失、重复、表格/行号、章节块范围）；
//  - 规则表回填（from/like/rebuild/新建表的行列、目标单元格、列越界）；
//  - 字段值/规则表/目录正文里的页码引用（节点存在、非目录目标、起止顺序）；
//  - 版式结构（表格网格、跨行跨列、块级字段）。
// 供抽取后自检、字段保存前校验、规则表生成前校验、导出前检查和“版式校验”接口共用；
// 不调用 OpenXmlHelper，也不读写文件，便于单测与复用。
import type { TemplateLayoutFile } from '../openxml/service';
import { collectRuleTableSpecs, type RuleTableLayoutField, type RuleTableSpec } from './bidTemplateRuleTables';
import {
  buildPageReferenceIndex,
  countPageReferences,
  validatePageReferenceText,
} from '../export/pageReferences';

export type TemplateLayoutIssueSeverity = 'error' | 'warning' | 'info';

export interface TemplateLayoutIssue {
  severity: TemplateLayoutIssueSeverity;
  code: string;
  message: string;
  path?: string;
  fieldId?: string;
  fieldName?: string;
  chapterId?: string;
  tableId?: string;
  row?: number;
  column?: number;
}

export interface LayoutChapterLike {
  id?: string;
  title?: string;
  start_block?: number;
  end_block?: number;
  rule_page?: boolean;
  auto_fill?: boolean;
}

export interface LayoutFieldDefinitionLike {
  id: string;
  name?: string;
  kind?: string;
  fill_by?: string;
  table_id?: string;
  row?: number;
  entry?: boolean;
  section?: string;
  subject?: string;
}

export interface LayoutFieldsFileLike {
  chapters?: LayoutChapterLike[];
  fields?: LayoutFieldDefinitionLike[] | null;
}

export interface RuleTableCellLike {
  column: number;
  value: string;
}

export interface RuleTableRowLike {
  from?: number;
  like?: number;
  group?: string;
  values?: string[];
  cells?: RuleTableCellLike[];
}

export interface RuleTableFillLike {
  field_ids?: string[];
  slot?: string;
  rebuild?: boolean;
  columns?: string[];
  rows?: RuleTableRowLike[];
}

export interface LayoutFieldSlot {
  fieldId: string;
  occurrence: 'inline' | 'block';
  path: string;
  blockIndex?: number;
  tableKey?: string;
  tableRow?: number;
  tableColumn?: number;
}

export interface TemplateLayoutCheckStats {
  errors: number;
  warnings: number;
  infos: number;
  fieldCount: number;
  slotCount: number;
  tableCount: number;
  ruleTableCount: number;
  pageRefCount: number;
}

export interface TemplateLayoutCheckReport {
  ok: boolean;
  scope: 'bid-template';
  skipped?: boolean;
  checkedAt?: string;
  summary: TemplateLayoutCheckStats;
  issues: TemplateLayoutIssue[];
}

export interface TemplateTextEntry {
  path: string;
  text: string;
  label?: string;
  fieldId?: string;
}

export interface TemplateLayoutCheckOptions {
  ruleTables?: RuleTableFillLike[];
  /** field-values.json 的原始内容（对象或数组均可）。 */
  values?: unknown;
  /** 投标文件目录；用于校验页码引用，并同时校验目录正文里的引用。 */
  outline?: Array<Record<string, unknown>>;
  /** 调用方已判定的问题（如最终模板文件缺失、版式读取失败）。 */
  extraIssues?: TemplateLayoutIssue[];
}

interface ScanContext {
  tableKey?: string;
  tableRow?: number;
  tableColumn?: number;
}

interface ScanResult {
  slots: LayoutFieldSlot[];
  issues: TemplateLayoutIssue[];
  tableCount: number;
  maxBlockIndex: number | null;
}

interface ColumnValidation {
  columns: string[];
  valid: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim();
}

function createIssue(
  severity: TemplateLayoutIssueSeverity,
  code: string,
  message: string,
  extra: Omit<TemplateLayoutIssue, 'severity' | 'code' | 'message'> = {},
): TemplateLayoutIssue {
  return { severity, code, message, ...extra };
}

/** 扫描版式里的全部字段槽位与结构问题。 */
function scanLayout(layout: unknown): ScanResult {
  const issues: TemplateLayoutIssue[] = [];
  const slots: LayoutFieldSlot[] = [];
  let tableCount = 0;
  const root = isRecord(layout) ? layout : null;
  if (!root) {
    issues.push(createIssue('error', 'layout_invalid', '商务模板版式不是有效对象', { path: 'layout' }));
    return { slots, issues, tableCount, maxBlockIndex: null };
  }
  if (root.version !== undefined && root.version !== 1) {
    issues.push(createIssue('warning', 'layout_version_unexpected', `商务模板版式版本为 ${String(root.version)}，当前按版本 1 解析`, { path: 'version' }));
  }
  if (!Number.isFinite(root.base_size)) {
    issues.push(createIssue('warning', 'layout_base_size_invalid', '商务模板版式缺少有效的默认字号 base_size', { path: 'base_size' }));
  }
  if (!Array.isArray(root.blocks)) {
    issues.push(createIssue('error', 'layout_blocks_invalid', '商务模板版式缺少 blocks 数组', { path: 'blocks' }));
    return { slots, issues, tableCount, maxBlockIndex: null };
  }
  const blocks = root.blocks;
  let maxTopIndex: number | null = null;

  const walk = (items: unknown[], path: string, ctx: ScanContext, topLevel: boolean): void => {
    items.forEach((raw, index) => {
      const blockPath = `${path}[${index}]`;
      const block = isRecord(raw) ? raw : null;
      if (!block) {
        issues.push(createIssue('error', 'layout_block_invalid', '版式块不是有效对象', { path: blockPath }));
        return;
      }
      const type = textOf(block.type) || 'paragraph';
      if (block.index !== undefined) {
        if (!Number.isInteger(block.index) || (block.index as number) < 0) {
          issues.push(createIssue('error', 'layout_block_index_invalid', `版式块序号 ${String(block.index)} 无效`, { path: `${blockPath}.index` }));
        } else if (topLevel) {
          maxTopIndex = maxTopIndex === null ? (block.index as number) : Math.max(maxTopIndex, block.index as number);
        }
      }
      const blockIndex = Number.isInteger(block.index) && (block.index as number) >= 0 ? block.index as number : undefined;

      if (type === 'paragraph') {
        if (block.segments !== undefined && !Array.isArray(block.segments)) {
          issues.push(createIssue('error', 'layout_segments_invalid', '版式段落的 segments 不是数组', { path: `${blockPath}.segments` }));
        }
        const segments = Array.isArray(block.segments) ? block.segments : [];
        segments.forEach((rawSegment, segmentIndex) => {
          const segmentPath = `${blockPath}.segments[${segmentIndex}]`;
          const segment = isRecord(rawSegment) ? rawSegment : null;
          if (!segment) {
            issues.push(createIssue('error', 'layout_segment_invalid', '版式段落的文字片段不是有效对象', { path: segmentPath }));
            return;
          }
          if (segment.field_id === undefined) return;
          const fieldId = textOf(segment.field_id);
          if (!fieldId) {
            issues.push(createIssue('error', 'layout_field_id_empty', '版式段落里的字段槽位缺少 field_id', { path: `${segmentPath}.field_id` }));
            return;
          }
          slots.push({
            fieldId,
            occurrence: 'inline',
            path: segmentPath,
            ...(blockIndex !== undefined ? { blockIndex } : {}),
            ...ctx,
          });
        });
        return;
      }

      if (type === 'field') {
        const fieldId = textOf(block.field_id);
        if (!fieldId) {
          issues.push(createIssue('error', 'layout_field_id_empty', '块级字段控件缺少 field_id', { path: `${blockPath}.field_id` }));
        } else {
          slots.push({
            fieldId,
            occurrence: 'block',
            path: blockPath,
            ...(blockIndex !== undefined ? { blockIndex } : {}),
            ...ctx,
          });
        }
        if (block.blocks !== undefined && !Array.isArray(block.blocks)) {
          issues.push(createIssue('error', 'layout_field_blocks_invalid', '块级字段控件的 blocks 不是数组', { path: `${blockPath}.blocks` }));
          return;
        }
        walk(Array.isArray(block.blocks) ? block.blocks : [], `${blockPath}.blocks`, ctx, false);
        return;
      }

      if (type === 'table') {
        tableCount += 1;
        const tableKey = blockPath;
        if (block.columns !== undefined) {
          if (!Array.isArray(block.columns)) {
            issues.push(createIssue('error', 'layout_table_columns_invalid', '版式表格的 columns 不是数组', { path: `${blockPath}.columns` }));
          } else {
            block.columns.forEach((width, widthIndex) => {
              if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
                issues.push(createIssue('warning', 'layout_table_width_invalid', `版式表格第 ${widthIndex + 1} 列宽度无效`, { path: `${blockPath}.columns[${widthIndex}]` }));
              }
            });
          }
        }
        const columnCount = Array.isArray(block.columns) ? block.columns.length : 0;
        if (!Array.isArray(block.rows)) {
          issues.push(createIssue('error', 'layout_table_rows_invalid', '版式表格缺少 rows 数组', { path: `${blockPath}.rows` }));
          return;
        }
        block.rows.forEach((rawRow, rowIndex) => {
          const rowPath = `${blockPath}.rows[${rowIndex}]`;
          const row = isRecord(rawRow) ? rawRow : null;
          if (!row || !Array.isArray(row.cells)) {
            issues.push(createIssue('error', 'layout_table_row_invalid', `版式表格第 ${rowIndex + 1} 行缺少 cells 数组`, { path: rowPath }));
            return;
          }
          let runningColumn = 0;
          row.cells.forEach((rawCell, cellIndex) => {
            const cellPath = `${rowPath}.cells[${cellIndex}]`;
            const cell = isRecord(rawCell) ? rawCell : null;
            if (!cell) {
              issues.push(createIssue('error', 'layout_table_cell_invalid', `版式表格第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格不是有效对象`, { path: cellPath }));
              return;
            }
            let startColumn = runningColumn;
            if (cell.column !== undefined) {
              if (!Number.isInteger(cell.column) || (cell.column as number) < 0) {
                issues.push(createIssue('error', 'layout_table_column_invalid', `版式表格第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格的 column 无效`, { path: `${cellPath}.column` }));
              } else {
                startColumn = cell.column as number;
              }
            }
            let colSpan = 1;
            if (cell.col_span !== undefined) {
              if (!Number.isInteger(cell.col_span) || (cell.col_span as number) < 1) {
                issues.push(createIssue('error', 'layout_table_span_invalid', `版式表格第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格的 col_span 无效`, { path: `${cellPath}.col_span` }));
              } else {
                colSpan = cell.col_span as number;
              }
            }
            if (cell.row_span !== undefined && (!Number.isInteger(cell.row_span) || (cell.row_span as number) < 1)) {
              issues.push(createIssue('error', 'layout_table_span_invalid', `版式表格第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格的 row_span 无效`, { path: `${cellPath}.row_span` }));
            }
            if (startColumn < runningColumn) {
              issues.push(createIssue('error', 'layout_table_cell_overlap', `版式表格第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格与前面的单元格列范围重叠`, { path: `${cellPath}.column` }));
            }
            const endColumn = startColumn + colSpan;
            if (columnCount > 0 && endColumn > columnCount) {
              issues.push(createIssue(
                'error',
                'layout_table_grid_overflow',
                `版式表格第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格从第 ${startColumn + 1} 列起跨 ${colSpan} 列，超出表格列数 ${columnCount}`,
                { path: `${cellPath}.column` },
              ));
            }
            runningColumn = Math.max(runningColumn, endColumn);
            if (cell.blocks !== undefined && !Array.isArray(cell.blocks)) {
              issues.push(createIssue('error', 'layout_table_cell_blocks_invalid', `版式表格第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格的 blocks 不是数组`, { path: `${cellPath}.blocks` }));
              return;
            }
            walk(Array.isArray(cell.blocks) ? cell.blocks : [], `${cellPath}.blocks`, {
              tableKey,
              tableRow: rowIndex + 1,
              tableColumn: startColumn,
            }, false);
          });
        });
        return;
      }

      issues.push(createIssue('error', 'layout_block_type_invalid', `不支持的版式块类型：${type}`, { path: `${blockPath}.type` }));
    });
  };

  walk(blocks, 'blocks', {}, true);
  const maxBlockIndex = blocks.length ? (maxTopIndex === null ? blocks.length - 1 : maxTopIndex) : -1;
  return { slots, issues, tableCount, maxBlockIndex };
}

/** 收集版式里的全部字段槽位（含段落行内与块级控件、表格内位置）。 */
export function collectLayoutFieldSlots(layout: TemplateLayoutFile): LayoutFieldSlot[] {
  return scanLayout(layout).slots;
}

/** 只校验版式结构（表格网格、跨度、字段槽位 id 等）。 */
export function checkTemplateLayoutStructure(layout: TemplateLayoutFile): TemplateLayoutIssue[] {
  return scanLayout(layout).issues;
}

function validateColumns(raw: unknown): ColumnValidation {
  if (!Array.isArray(raw)) return { columns: [], valid: false };
  const columns = raw.map((entry) => textOf(entry));
  const valid = columns.length >= 2 && columns.every(Boolean) && new Set(columns).size === columns.length;
  return { columns, valid };
}

function checkFieldsAgainstScan(scan: ScanResult, fieldsFile: LayoutFieldsFileLike): TemplateLayoutIssue[] {
  const issues: TemplateLayoutIssue[] = [];
  const rawFields = fieldsFile?.fields;
  if (!Array.isArray(rawFields)) {
    issues.push(createIssue('error', 'fields_invalid', '商务模板字段清单缺少 fields 数组', { path: 'fields' }));
    return issues;
  }
  const fields = rawFields;
  if (!fields.length) {
    issues.push(createIssue('warning', 'fields_empty', '商务模板字段清单为空', { path: 'fields' }));
  }
  const fieldsById = new Map<string, LayoutFieldDefinitionLike>();
  const firstFieldIndex = new Map<string, number>();
  fields.forEach((rawField, index) => {
    const fieldPath = `fields[${index}]`;
    const field = isRecord(rawField) ? rawField as unknown as LayoutFieldDefinitionLike : null;
    if (!field) {
      issues.push(createIssue('error', 'field_invalid', '字段定义不是有效对象', { path: fieldPath }));
      return;
    }
    const id = textOf(field.id);
    if (!id) {
      issues.push(createIssue('error', 'field_id_empty', '字段定义缺少 id', { path: fieldPath }));
      return;
    }
    if (firstFieldIndex.has(id)) {
      issues.push(createIssue(
        'error',
        'field_duplicate_id',
        `字段 ID ${id} 重复（fields[${firstFieldIndex.get(id)}] 与 fields[${index}]）`,
        { path: fieldPath, fieldId: id, fieldName: textOf(field.name) || undefined },
      ));
      return;
    }
    firstFieldIndex.set(id, index);
    fieldsById.set(id, field);
    const kind = textOf(field.kind) || 'text';
    if (!['text', 'choice', 'select', 'attachment', 'table'].includes(kind)) {
      issues.push(createIssue('warning', 'field_kind_unknown', `字段“${textOf(field.name) || id}”（${id}）的类型 ${kind} 无法识别`, { path: `${fieldPath}.kind`, fieldId: id }));
    }
    const fillBy = textOf(field.fill_by);
    if (fillBy && !['ai', 'manual', 'rule'].includes(fillBy)) {
      issues.push(createIssue('warning', 'field_fill_by_unknown', `字段“${textOf(field.name) || id}”（${id}）的填写方式 ${fillBy} 无法识别`, { path: `${fieldPath}.fill_by`, fieldId: id }));
    }
    if (kind === 'table' && fillBy !== 'rule') {
      issues.push(createIssue('error', 'table_slot_fill_by_mismatch', `表格位置字段“${textOf(field.name) || id}”（${id}）的 fill_by 必须是 rule`, { path: `${fieldPath}.fill_by`, fieldId: id }));
    }
    if (fillBy === 'rule' && kind !== 'table' && !textOf(field.table_id)) {
      issues.push(createIssue('error', 'rule_field_outside_table', `规则字段“${textOf(field.name) || id}”（${id}）不在表格中（缺少 table_id）`, { path: fieldPath, fieldId: id }));
    }
  });

  const slotsByField = new Map<string, LayoutFieldSlot[]>();
  for (const slot of scan.slots) {
    const list = slotsByField.get(slot.fieldId) || [];
    list.push(slot);
    slotsByField.set(slot.fieldId, list);
  }
  for (const [fieldId, list] of slotsByField) {
    if (!fieldsById.has(fieldId)) {
      issues.push(createIssue(
        'error',
        'field_slot_unknown',
        `最终模板版式中的字段槽位 ${fieldId} 没有对应的字段定义（fields.json 可能已过期，请重新抽取商务模板）`,
        { path: list[0]?.path, fieldId },
      ));
    }
  }

  const chapterIndexByField = new Map<string, number>();
  fields.forEach((rawField, index) => {
    if (isRecord(rawField) && textOf(rawField.id)) chapterIndexByField.set(textOf(rawField.id), index);
  });

  fieldsById.forEach((field, id) => {
    const fieldName = textOf(field.name) || id;
    const fieldPath = `fields[${chapterIndexByField.get(id) ?? 0}]`;
    const list = slotsByField.get(id) || [];
    if (!list.length) {
      issues.push(createIssue(
        'error',
        'field_slot_missing',
        `字段“${fieldName}”（${id}）在最终模板版式中找不到对应的字段槽位`,
        { path: fieldPath, fieldId: id, fieldName: textOf(field.name) || undefined },
      ));
      return;
    }
    const kind = textOf(field.kind) || 'text';
    const blockSlots = list.filter((slot) => slot.occurrence === 'block');
    if (kind === 'table') {
      if (!blockSlots.length) {
        issues.push(createIssue(
          'error',
          'table_slot_missing',
          `表格位置字段“${fieldName}”（${id}）在版式中不是块级字段控件，无法在该位置新建表格`,
          { path: list[0]?.path, fieldId: id, fieldName: textOf(field.name) || undefined },
        ));
      }
    } else if (blockSlots.length) {
      issues.push(createIssue(
        'warning',
        'field_slot_block_unexpected',
        `字段“${fieldName}”（${id}）出现在块级字段控件中，但它不是表格位置字段`,
        { path: blockSlots[0].path, fieldId: id },
      ));
    }

    const tableSlots = list.filter((slot) => Boolean(slot.tableKey));
    const tableId = textOf(field.table_id);
    if (tableId) {
      if (!tableSlots.length) {
        issues.push(createIssue(
          'error',
          'field_table_slot_missing',
          `字段“${fieldName}”（${id}）标记为表格字段（table_id=${tableId}），但版式槽位不在任何表格中`,
          { path: list[0]?.path, fieldId: id, tableId },
        ));
      } else {
        const tableKeys = new Set(tableSlots.map((slot) => slot.tableKey));
        if (tableKeys.size > 1) {
          issues.push(createIssue(
            'error',
            'field_table_mismatch',
            `字段“${fieldName}”（${id}）的多个槽位分布在不同的版式表格中`,
            { path: tableSlots[0].path, fieldId: id, tableId },
          ));
        }
        if (field.row !== undefined && field.row !== null) {
          if (!Number.isInteger(field.row) || Number(field.row) < 1) {
            issues.push(createIssue('error', 'field_row_invalid', `字段“${fieldName}”（${id}）的表格行号 ${String(field.row)} 无效`, { path: fieldPath, fieldId: id, tableId }));
          } else if (!tableSlots.some((slot) => slot.tableRow === field.row)) {
            const slotRows = [...new Set(tableSlots.map((slot) => slot.tableRow).filter((row): row is number => row !== undefined))];
            issues.push(createIssue(
              'error',
              'field_row_mismatch',
              `字段“${fieldName}”（${id}）声明位于表格第 ${field.row} 行，但版式槽位位于第 ${slotRows.join('、') || '未知'} 行`,
              { path: tableSlots[0].path, fieldId: id, tableId, row: field.row },
            ));
          }
        }
      }
    } else if (field.row !== undefined && field.row !== null) {
      issues.push(createIssue('warning', 'field_row_without_table', `字段“${fieldName}”（${id}）带有表格行号但缺少 table_id`, { path: fieldPath, fieldId: id }));
    }
  });

  // 同一 table_id 的字段必须落在同一张版式表格里。
  const fieldsByTableId = new Map<string, LayoutFieldDefinitionLike[]>();
  fieldsById.forEach((field) => {
    const tableId = textOf(field.table_id);
    if (!tableId) return;
    const group = fieldsByTableId.get(tableId) || [];
    group.push(field);
    fieldsByTableId.set(tableId, group);
  });
  fieldsByTableId.forEach((group, tableId) => {
    if (group.length < 2) return;
    const tableKeys = new Set<string>();
    for (const field of group) {
      for (const slot of slotsByField.get(textOf(field.id)) || []) {
        if (slot.tableKey) tableKeys.add(slot.tableKey);
      }
    }
    if (tableKeys.size > 1) {
      issues.push(createIssue(
        'error',
        'field_table_group_mismatch',
        `同一 table_id=${tableId} 的字段分布在不同的版式表格中：${group.map((field) => `${textOf(field.name) || textOf(field.id)}(${field.id})`).join('、')}`,
        { tableId, fieldId: textOf(group[0]?.id) || undefined },
      ));
    }
  });

  // 章节块范围（fields.json 的 chapters 为最终模板块号）。
  const chapters = Array.isArray(fieldsFile?.chapters) ? fieldsFile.chapters : [];
  const seenChapterIds = new Set<string>();
  const ranges: Array<{ start: number; end: number; id: string; index: number }> = [];
  chapters.forEach((rawChapter, index) => {
    const chapterPath = `chapters[${index}]`;
    const chapter = isRecord(rawChapter) ? rawChapter as unknown as LayoutChapterLike : null;
    if (!chapter) {
      issues.push(createIssue('error', 'chapter_invalid', '章节范围不是有效对象', { path: chapterPath }));
      return;
    }
    const id = textOf(chapter.id);
    if (!id) {
      issues.push(createIssue('error', 'chapter_id_empty', '章节范围缺少 id', { path: chapterPath }));
    } else if (seenChapterIds.has(id)) {
      issues.push(createIssue('error', 'chapter_duplicate_id', `章节 ID ${id} 重复`, { path: chapterPath, chapterId: id }));
    } else {
      seenChapterIds.add(id);
    }
    const start = chapter.start_block;
    const end = chapter.end_block;
    if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < 0 || (end as number) <= (start as number)) {
      issues.push(createIssue(
        'error',
        'chapter_range_invalid',
        `章节 ${id || index} 的块范围 [${String(start)}, ${String(end)}) 无效`,
        { path: chapterPath, ...(id ? { chapterId: id } : {}) },
      ));
      return;
    }
    if (scan.maxBlockIndex !== null) {
      if ((start as number) > scan.maxBlockIndex + 1 || (end as number) > scan.maxBlockIndex + 2) {
        issues.push(createIssue(
          'error',
          'chapter_range_out_of_bounds',
          `章节 ${id || index} 的块范围 [${String(start)}, ${String(end)}) 超出最终模板版式的块范围（0-${scan.maxBlockIndex}）`,
          { path: chapterPath, ...(id ? { chapterId: id } : {}) },
        ));
        return;
      }
    }
    ranges.push({ start: start as number, end: end as number, id: id || String(index), index });
  });
  ranges.sort((a, b) => a.start - b.start || a.index - b.index);
  for (let index = 1; index < ranges.length; index += 1) {
    const previous = ranges[index - 1];
    const current = ranges[index];
    if (current.start < previous.end && current.start >= previous.start) {
      issues.push(createIssue(
        'warning',
        'chapter_range_overlap',
        `章节 ${current.id} 的块范围 [${current.start}, ${current.end}) 与章节 ${previous.id} 的块范围重叠`,
        { path: `chapters[${current.index}]`, chapterId: current.id },
      ));
    }
  }
  return issues;
}

/** 校验字段定义与版式、字段槽位、章节块范围的对应关系。 */
export function checkTemplateFields(layout: TemplateLayoutFile, fieldsFile: LayoutFieldsFileLike): TemplateLayoutIssue[] {
  const scan = scanLayout(layout);
  return checkFieldsAgainstScan(scan, fieldsFile);
}

/** 校验规则表回填（RuleTableWriter 契约）：目标、行号/列号、越界、重复、from/like 与新建表形状。 */
export function checkRuleTableFills(
  layout: TemplateLayoutFile | null | undefined,
  fields: LayoutFieldDefinitionLike[],
  fills: RuleTableFillLike[],
): TemplateLayoutIssue[] {
  const issues: TemplateLayoutIssue[] = [];
  if (!layout) return issues;
  const specs = collectRuleTableSpecs(layout, fields as RuleTableLayoutField[]);
  const specByListField = new Map<string, RuleTableSpec>();
  for (const spec of specs.tables) {
    for (const fieldId of spec.field_ids) specByListField.set(fieldId, spec);
  }
  const slotIds = new Set(specs.slots.map((slot) => slot.slot));
  const fieldById = new Map(fields.map((field) => [field.id, field]));
  const seenTargets = new Map<string, number>();
  const fillList = Array.isArray(fills) ? fills : [];
  if (!Array.isArray(fills)) {
    issues.push(createIssue('error', 'rule_tables_invalid', '规则表清单不是数组', { path: 'ruleTables' }));
  }

  const issueAt = (
    severity: TemplateLayoutIssueSeverity,
    code: string,
    message: string,
    path: string,
    extra: Omit<TemplateLayoutIssue, 'severity' | 'code' | 'message' | 'path'> = {},
  ): void => {
    issues.push(createIssue(severity, code, message, { path, ...extra }));
  };

  const validateNewTableRows = (
    fill: RuleTableFillLike,
    fillPath: string,
    columns: ColumnValidation,
    label: string,
  ): void => {
    const rows = Array.isArray(fill.rows) ? fill.rows : null;
    if (!rows) {
      issueAt('error', 'rule_table_rows_invalid', `${label}缺少 rows 数组`, `${fillPath}.rows`);
      return;
    }
    if (!rows.length) {
      issueAt('error', 'rule_table_rows_empty', `${label}没有任何行`, `${fillPath}.rows`);
      return;
    }
    let dataRowCount = 0;
    rows.forEach((rawRow, rowIndex) => {
      const rowPath = `${fillPath}.rows[${rowIndex}]`;
      const row = isRecord(rawRow) ? rawRow as unknown as RuleTableRowLike : null;
      if (!row) {
        issueAt('error', 'rule_table_row_invalid', `${label}第 ${rowIndex + 1} 行不是有效对象`, rowPath);
        return;
      }
      if (row.from !== undefined || row.like !== undefined) {
        issueAt('error', 'rule_table_row_reference_not_allowed', `${label}第 ${rowIndex + 1} 行是新建/重建表，不写 from 或 like`, rowPath);
      }
      if (row.cells !== undefined && Array.isArray(row.cells) && row.cells.length) {
        issueAt('error', 'rule_table_cells_not_allowed', `${label}第 ${rowIndex + 1} 行是新建/重建表，不写 cells`, rowPath);
      }
      const group = row.group;
      if (group !== undefined && group !== null) {
        if (typeof group !== 'string' || !group.trim()) {
          issueAt('error', 'rule_table_group_invalid', `${label}第 ${rowIndex + 1} 行的分组标题不能为空`, `${rowPath}.group`);
        }
        if (row.values !== undefined && (!Array.isArray(row.values) || row.values.length > 0)) {
          issueAt('error', 'rule_table_group_values', `${label}第 ${rowIndex + 1} 行是分组行，不写 values`, `${rowPath}.values`);
        }
        return;
      }
      if (!Array.isArray(row.values)) {
        issueAt('error', 'rule_table_values_invalid', `${label}第 ${rowIndex + 1} 行缺少 values 数组`, `${rowPath}.values`);
        return;
      }
      if (columns.valid && row.values.length !== columns.columns.length) {
        issueAt(
          'error',
          'rule_table_values_length',
          `${label}第 ${rowIndex + 1} 行有 ${row.values.length} 格，与 ${columns.columns.length} 列不一致`,
          `${rowPath}.values`,
        );
      }
      row.values.forEach((value, valueIndex) => {
        if (typeof value !== 'string') {
          issueAt('error', 'rule_table_value_invalid', `${label}第 ${rowIndex + 1} 行第 ${valueIndex + 1} 格不是文字`, `${rowPath}.values[${valueIndex}]`);
        }
      });
      dataRowCount += 1;
    });
    if (dataRowCount === 0) {
      issueAt('error', 'rule_table_rows_empty', `${label}至少要有一行数据内容`, `${fillPath}.rows`);
    }
  };

  const validateListRows = (fill: RuleTableFillLike, fillPath: string, spec: RuleTableSpec, label: string): void => {
    const rows = Array.isArray(fill.rows) ? fill.rows : null;
    if (!rows) {
      issueAt('error', 'rule_table_rows_invalid', `${label}缺少 rows 数组`, `${fillPath}.rows`);
      return;
    }
    let lastFrom = 0;
    rows.forEach((rawRow, rowIndex) => {
      const rowPath = `${fillPath}.rows[${rowIndex}]`;
      const row = isRecord(rawRow) ? rawRow as unknown as RuleTableRowLike : null;
      if (!row) {
        issueAt('error', 'rule_table_row_invalid', `${label}第 ${rowIndex + 1} 行不是有效对象`, rowPath);
        return;
      }
      const hasFrom = row.from !== undefined && row.from !== null;
      const hasLike = row.like !== undefined && row.like !== null;
      if (row.group !== undefined && row.group !== null) {
        issueAt('error', 'rule_table_row_group_not_allowed', `${label}第 ${rowIndex + 1} 行：照原表填写的表格不写 group，新增分段行请用 like`, `${rowPath}.group`);
      }
      if (row.values !== undefined && (!Array.isArray(row.values) || row.values.length > 0)) {
        issueAt('error', 'rule_table_values_not_allowed', `${label}第 ${rowIndex + 1} 行：照原表填写的表格用 cells 写格子，不写 values`, `${rowPath}.values`);
      }
      if (hasFrom === hasLike) {
        issueAt('error', 'rule_table_row_reference', `${label}第 ${rowIndex + 1} 行须且只能写 from 或 like 之一`, rowPath);
      }
      const reference = hasFrom ? row.from : hasLike ? row.like : undefined;
      let referenceValid = false;
      if (reference !== undefined) {
        if (!Number.isInteger(reference) || (reference as number) < 1) {
          issueAt('error', 'rule_table_row_index_invalid', `${label}第 ${rowIndex + 1} 行的行号 ${String(reference)} 无效`, rowPath);
        } else if ((reference as number) > spec.row_count) {
          issueAt(
            'error',
            'rule_table_row_out_of_range',
            `${label}引用了第 ${reference} 行，模板表格只有 ${spec.row_count} 行`,
            rowPath,
            { tableId: spec.table_id, row: reference as number },
          );
        } else {
          referenceValid = true;
        }
      }
      if (hasFrom && referenceValid) {
        if ((reference as number) <= lastFrom) {
          issueAt(
            'error',
            'rule_table_from_not_increasing',
            `${label}第 ${rowIndex + 1} 行的 from=${reference} 没有按行号递增`,
            rowPath,
            { tableId: spec.table_id, row: reference as number },
          );
        }
        lastFrom = Math.max(lastFrom, reference as number);
      }
      if (row.cells !== undefined && !Array.isArray(row.cells)) {
        issueAt('error', 'rule_table_cells_invalid', `${label}第 ${rowIndex + 1} 行的 cells 不是数组`, `${rowPath}.cells`);
        return;
      }
      const cells = Array.isArray(row.cells) ? row.cells : [];
      const seenColumns = new Set<number>();
      const specRow = referenceValid ? spec.rows[(reference as number) - 1] : undefined;
      const cellsByColumn = new Map<number, { column: number; rule_field_id?: string }>();
      for (const cell of specRow?.cells || []) cellsByColumn.set(cell.column, cell);
      cells.forEach((rawCell, cellIndex) => {
        const cellPath = `${rowPath}.cells[${cellIndex}]`;
        const cell = isRecord(rawCell) ? rawCell as unknown as RuleTableCellLike : null;
        if (!cell) {
          issueAt('error', 'rule_table_cell_invalid', `${label}第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格不是有效对象`, cellPath);
          return;
        }
        if (!Number.isInteger(cell.column) || cell.column < 0) {
          issueAt('error', 'rule_table_column_invalid', `${label}第 ${rowIndex + 1} 行第 ${cellIndex + 1} 格的列号 ${String(cell.column)} 无效`, `${cellPath}.column`);
          return;
        }
        if (cell.column >= spec.grid_columns) {
          issueAt(
            'error',
            'rule_table_column_out_of_range',
            `${label}第 ${rowIndex + 1} 行第 ${cell.column + 1} 列超出表格列数 ${spec.grid_columns}`,
            `${cellPath}.column`,
            { tableId: spec.table_id, row: referenceValid ? reference as number : undefined, column: cell.column },
          );
        }
        if (seenColumns.has(cell.column)) {
          issueAt('error', 'rule_table_cells_duplicate', `${label}第 ${rowIndex + 1} 行第 ${cell.column + 1} 列重复提交`, `${cellPath}.column`);
        }
        seenColumns.add(cell.column);
        if (typeof cell.value !== 'string') {
          issueAt('error', 'rule_table_value_invalid', `${label}第 ${rowIndex + 1} 行第 ${cell.column + 1} 格的值不是文字`, `${cellPath}.value`);
        }
        if (specRow) {
          const targetCell = cellsByColumn.get(cell.column);
          if (!targetCell) {
            issueAt(
              'error',
              'rule_table_column_missing',
              `${label}第 ${rowIndex + 1} 行没有从第 ${cell.column + 1} 列开始的单元格`,
              `${cellPath}.column`,
              { tableId: spec.table_id, row: reference as number, column: cell.column },
            );
          } else if (hasFrom && !targetCell.rule_field_id) {
            issueAt(
              'warning',
              'rule_table_column_not_rule',
              `${label}第 ${rowIndex + 1} 行第 ${cell.column + 1} 列不是规则格，原地填写不会改写该格`,
              `${cellPath}.column`,
              { tableId: spec.table_id, row: reference as number, column: cell.column },
            );
          }
        }
      });
    });
  };

  fillList.forEach((rawFill, fillIndex) => {
    const fillPath = `ruleTables[${fillIndex}]`;
    const fill = isRecord(rawFill) ? rawFill as unknown as RuleTableFillLike : null;
    if (!fill) {
      issueAt('error', 'rule_table_not_object', `规则表第 ${fillIndex + 1} 项不是有效对象`, fillPath);
      return;
    }
    const slot = textOf(fill.slot);
    const hasSlot = Boolean(slot);
    const rawFieldIds = fill.field_ids;
    const hasFields = Array.isArray(rawFieldIds) && rawFieldIds.length > 0;
    if (fill.slot !== undefined && !hasSlot) {
      issueAt('error', 'rule_table_target_invalid', `规则表第 ${fillIndex + 1} 项的 slot 为空`, `${fillPath}.slot`);
    }
    if (rawFieldIds !== undefined && !Array.isArray(rawFieldIds)) {
      issueAt('error', 'rule_table_target_invalid', `规则表第 ${fillIndex + 1} 项的 field_ids 不是数组`, `${fillPath}.field_ids`);
    }
    if (hasSlot && rawFieldIds !== undefined) {
      issueAt('error', 'rule_table_target', `规则表第 ${fillIndex + 1} 项不能同时给出 slot 与 field_ids`, fillPath);
    }
    if (hasSlot && !hasFields) {
      // 表格位置新建表。
      if (fill.rebuild !== undefined && typeof fill.rebuild !== 'boolean') {
        issueAt('error', 'rule_table_rebuild_invalid', `规则表第 ${fillIndex + 1} 项的 rebuild 不是布尔值`, `${fillPath}.rebuild`);
      }
      if (fill.rebuild === true) {
        issueAt('error', 'rule_table_slot_rebuild', `规则表表格位置 ${slot} 是新建表，不写 rebuild`, `${fillPath}.rebuild`);
      }
      if (!slotIds.has(slot)) {
        issueAt('error', 'rule_table_slot_unknown', `规则表表格位置 ${slot} 不是当前版式中可新建表格的规则字段`, `${fillPath}.slot`, { fieldId: slot });
      }
      const targetKey = `slot:${slot}`;
      if (seenTargets.has(targetKey)) {
        issueAt('error', 'rule_table_duplicate', `规则表表格位置 ${slot} 重复提交（首次在 ruleTables[${seenTargets.get(targetKey)}]）`, fillPath, { fieldId: slot });
      } else {
        seenTargets.set(targetKey, fillIndex);
      }
      const columns = validateColumns(fill.columns);
      if (fill.columns === undefined) {
        issueAt('error', 'rule_table_rebuild_columns', `规则表表格位置 ${slot} 缺少 columns`, `${fillPath}.columns`);
      } else if (!Array.isArray(fill.columns)) {
        issueAt('error', 'rule_table_rebuild_columns', `规则表表格位置 ${slot} 的 columns 不是数组`, `${fillPath}.columns`);
      } else if (columns.columns.length < 2) {
        issueAt('error', 'rule_table_rebuild_columns', `规则表表格位置 ${slot} 至少需要 2 列`, `${fillPath}.columns`);
      } else if (columns.columns.some((column) => !column)) {
        issueAt('error', 'rule_table_rebuild_columns', `规则表表格位置 ${slot} 的 columns 存在空列名`, `${fillPath}.columns`);
      } else if (new Set(columns.columns).size !== columns.columns.length) {
        issueAt('error', 'rule_table_columns_duplicate', `规则表表格位置 ${slot} 的 columns 有重复列名`, `${fillPath}.columns`);
      }
      validateNewTableRows(fill, fillPath, columns, `规则表表格位置 ${slot} `);
      return;
    }
    if (!hasSlot && !hasFields) {
      issueAt('error', 'rule_table_target', `规则表第 ${fillIndex + 1} 项缺少 field_ids 或 slot`, fillPath);
      return;
    }
    if (hasSlot) return;

    // 清单表（照原表填写 / rebuild 重建）。
    if (fill.rebuild !== undefined && typeof fill.rebuild !== 'boolean') {
      issueAt('error', 'rule_table_rebuild_invalid', `规则表第 ${fillIndex + 1} 项的 rebuild 不是布尔值`, `${fillPath}.rebuild`);
    }
    const fieldIds = (rawFieldIds as unknown[]).map((entry) => textOf(entry));
    if (fieldIds.some((fieldId) => !fieldId)) {
      issueAt('error', 'rule_table_field_ids_invalid', `规则表第 ${fillIndex + 1} 项的 field_ids 存在空字段 ID`, `${fillPath}.field_ids`);
    }
    if (new Set(fieldIds).size !== fieldIds.length) {
      issueAt('error', 'rule_table_field_ids_invalid', `规则表第 ${fillIndex + 1} 项的 field_ids 有重复字段 ID`, `${fillPath}.field_ids`);
    }
    const matchedSpecs: RuleTableSpec[] = [];
    for (const fieldId of fieldIds) {
      if (!fieldId) continue;
      const field = fieldById.get(fieldId);
      if (!field) {
        issueAt('error', 'rule_table_field_unknown', `规则表引用的字段 ${fieldId} 不存在`, `${fillPath}.field_ids`, { fieldId });
        continue;
      }
      if (textOf(field.fill_by) !== 'rule') {
        issueAt('error', 'rule_table_field_not_rule', `规则表引用的字段 ${fieldId}（${textOf(field.name) || fieldId}）不是规则字段`, `${fillPath}.field_ids`, { fieldId });
        continue;
      }
      const spec = specByListField.get(fieldId);
      if (!spec) {
        issueAt(
          'error',
          'rule_table_field_not_in_table',
          `规则表引用的字段 ${fieldId}（${textOf(field.name) || fieldId}）不是版式表格中的规则字段（表格位置请用 slot）`,
          `${fillPath}.field_ids`,
          { fieldId },
        );
        continue;
      }
      if (!matchedSpecs.includes(spec)) matchedSpecs.push(spec);
    }
    if (matchedSpecs.length > 1) {
      issueAt(
        'error',
        'rule_table_fields_split',
        `规则表第 ${fillIndex + 1} 项的字段不在同一张表格中（${matchedSpecs.map((spec) => spec.table_id).join('、')}）`,
        `${fillPath}.field_ids`,
      );
    }
    const spec = matchedSpecs[0] || null;
    const label = spec ? `规则表 ${spec.table_id} ` : `规则表第 ${fillIndex + 1} 项`;
    if (spec) {
      if (seenTargets.has(spec.table_id)) {
        issueAt(
          'error',
          'rule_table_duplicate',
          `规则表 ${spec.table_id} 重复提交（首次在 ruleTables[${seenTargets.get(spec.table_id)}]）`,
          fillPath,
          { tableId: spec.table_id },
        );
      } else {
        seenTargets.set(spec.table_id, fillIndex);
      }
    }
    if (fill.rebuild === true) {
      if (!spec) {
        issueAt('error', 'rule_table_target_invalid', `规则表第 ${fillIndex + 1} 项设置了 rebuild，但无法确定要重建的表格`, fillPath);
      }
      const columns = validateColumns(fill.columns);
      if (fill.columns === undefined) {
        issueAt('error', 'rule_table_rebuild_columns', `${label}重建时缺少 columns`, `${fillPath}.columns`);
      } else if (!Array.isArray(fill.columns)) {
        issueAt('error', 'rule_table_rebuild_columns', `${label}重建时的 columns 不是数组`, `${fillPath}.columns`);
      } else if (columns.columns.length < 2) {
        issueAt('error', 'rule_table_rebuild_columns', `${label}重建时至少需要 2 列`, `${fillPath}.columns`);
      } else if (columns.columns.some((column) => !column)) {
        issueAt('error', 'rule_table_rebuild_columns', `${label}重建时的 columns 存在空列名`, `${fillPath}.columns`);
      } else if (new Set(columns.columns).size !== columns.columns.length) {
        issueAt('error', 'rule_table_columns_duplicate', `${label}重建时的 columns 有重复列名`, `${fillPath}.columns`);
      }
      validateNewTableRows(fill, fillPath, columns, `${label}重建表 `);
      return;
    }
    if (fill.columns !== undefined) {
      if (!Array.isArray(fill.columns)) {
        issueAt('error', 'rule_table_columns_not_allowed', `${label}照原表填写时不写 columns`, `${fillPath}.columns`);
      } else if (fill.columns.length > 0) {
        issueAt('error', 'rule_table_columns_not_allowed', `${label}照原表填写时不写 columns；需要重建请设置 rebuild=true`, `${fillPath}.columns`);
      }
    }
    if (!spec) return;
    validateListRows(fill, fillPath, spec, label);
  });

  return issues;
}

/** 收集规则表里会被写入 Word 的文字（列名、分组标题、数据行、页码引用）。 */
export function collectRuleTableTexts(fills: RuleTableFillLike[]): TemplateTextEntry[] {
  const entries: TemplateTextEntry[] = [];
  const list = Array.isArray(fills) ? fills : [];
  list.forEach((rawFill, fillIndex) => {
    const fill = isRecord(rawFill) ? rawFill as unknown as RuleTableFillLike : null;
    if (!fill) return;
    const fillPath = `ruleTables[${fillIndex}]`;
    const label = `规则表第 ${fillIndex + 1} 张`;
    if (Array.isArray(fill.columns)) {
      fill.columns.forEach((column, columnIndex) => {
        if (typeof column === 'string' && column.trim()) entries.push({ path: `${fillPath}.columns[${columnIndex}]`, text: column, label });
      });
    }
    if (!Array.isArray(fill.rows)) return;
    fill.rows.forEach((rawRow, rowIndex) => {
      const row = isRecord(rawRow) ? rawRow as unknown as RuleTableRowLike : null;
      if (!row) return;
      const rowPath = `${fillPath}.rows[${rowIndex}]`;
      if (typeof row.group === 'string' && row.group.trim()) entries.push({ path: `${rowPath}.group`, text: row.group, label });
      if (Array.isArray(row.values)) {
        row.values.forEach((value, valueIndex) => {
          if (typeof value === 'string' && value.trim()) entries.push({ path: `${rowPath}.values[${valueIndex}]`, text: value, label });
        });
      }
      if (Array.isArray(row.cells)) {
        row.cells.forEach((rawCell, cellIndex) => {
          if (isRecord(rawCell) && typeof rawCell.value === 'string' && rawCell.value.trim()) {
            entries.push({ path: `${rowPath}.cells[${cellIndex}].value`, text: rawCell.value, label });
          }
        });
      }
    });
  });
  return entries;
}

/** 收集 field-values.json 里的文字（value / option / selected / image），供页码引用与待填统计。 */
export function collectFieldValueTexts(values: unknown): TemplateTextEntry[] {
  const entries: TemplateTextEntry[] = [];
  const pushRecord = (fallbackId: string, raw: unknown, path: string): void => {
    if (typeof raw === 'string') {
      if (raw.trim()) entries.push({ path, text: raw, fieldId: fallbackId, label: `字段值 ${fallbackId}` });
      return;
    }
    const record = isRecord(raw) ? raw : null;
    if (!record) return;
    const fieldId = textOf(record.id) || fallbackId;
    for (const key of ['value', 'option', 'image']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) {
        entries.push({ path: `${path}.${key}`, text: value, fieldId, label: `字段值 ${fieldId}` });
      }
    }
    if (Array.isArray(record.selected)) {
      record.selected.forEach((item, index) => {
        if (typeof item === 'string' && item.trim()) {
          entries.push({ path: `${path}.selected[${index}]`, text: item, fieldId, label: `字段值 ${fieldId}` });
        }
      });
    }
  };
  if (Array.isArray(values)) {
    values.forEach((raw, index) => {
      const record = isRecord(raw) ? raw : null;
      pushRecord(textOf(record?.id) || String(index), raw, `values[${index}]`);
    });
  } else if (isRecord(values)) {
    for (const [id, raw] of Object.entries(values)) {
      const record = isRecord(raw) ? raw : null;
      pushRecord(textOf(record?.id) || id, raw, `values[${id}]`);
    }
  }
  return entries;
}

/** 收集目录各节点的正文 content，检查正文里的页码引用。 */
export function collectOutlineContentTexts(outline: unknown): TemplateTextEntry[] {
  const entries: TemplateTextEntry[] = [];
  let order = 0;
  const visit = (items: unknown): void => {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      const node = isRecord(raw) ? raw : null;
      if (!node) continue;
      const index = order;
      order += 1;
      const id = textOf(node.id);
      if (typeof node.content === 'string' && node.content.trim()) {
        entries.push({ path: `outline[${index}].content`, text: node.content, label: `目录节点 ${id || index}` });
      }
      visit(node.children);
    }
  };
  visit(outline);
  return entries;
}

/** 汇总一组问题为结构化报告。 */
export function buildTemplateLayoutCheckReport(
  issues: TemplateLayoutIssue[],
  stats: Partial<TemplateLayoutCheckStats> = {},
  options: { checkedAt?: string; skipped?: boolean } = {},
): TemplateLayoutCheckReport {
  const list = Array.isArray(issues) ? issues.filter(Boolean) : [];
  const errors = list.filter((item) => item.severity === 'error').length;
  const warnings = list.filter((item) => item.severity === 'warning').length;
  const infos = list.filter((item) => item.severity === 'info').length;
  return {
    ok: errors === 0,
    scope: 'bid-template',
    ...(options.skipped ? { skipped: true } : {}),
    ...(options.checkedAt ? { checkedAt: options.checkedAt } : {}),
    summary: {
      errors,
      warnings,
      infos,
      fieldCount: stats.fieldCount ?? 0,
      slotCount: stats.slotCount ?? 0,
      tableCount: stats.tableCount ?? 0,
      ruleTableCount: stats.ruleTableCount ?? 0,
      pageRefCount: stats.pageRefCount ?? 0,
    },
    issues: list,
  };
}

/** 把问题拼成简短提示（错误优先）。 */
export function formatTemplateLayoutIssues(issues: TemplateLayoutIssue[], limit = 3): string {
  const errors = issues.filter((item) => item.severity === 'error');
  const warnings = issues.filter((item) => item.severity === 'warning');
  const list = [...errors, ...warnings];
  if (!list.length) return '';
  const head = list.slice(0, limit).map((item) => item.message).join('；');
  return list.length > limit ? `${head}；另有 ${list.length - limit} 项` : head;
}

/** 报告级中文结论（用于导出告警/接口提示）。 */
export function formatTemplateLayoutCheckReport(report: TemplateLayoutCheckReport, limit = 3): string {
  if (report.skipped) return report.issues[0]?.message || '已跳过商务模板版式校验。';
  const errors = report.summary.errors;
  const warnings = report.summary.warnings;
  if (!errors && !warnings) return '商务模板版式校验通过。';
  const detail = formatTemplateLayoutIssues(report.issues, limit);
  return `商务模板版式校验发现 ${errors} 项错误、${warnings} 项提示：${detail}`;
}

/**
 * 对一份版式、字段定义、规则表、字段值与目录执行完整纯校验。
 * layout 为空时跳过版式相关检查（调用方可用 extraIssues 说明原因），仍会校验页码引用。
 */
export function checkTemplateLayout(
  layout: TemplateLayoutFile | null | undefined,
  fieldsFile: LayoutFieldsFileLike,
  options: TemplateLayoutCheckOptions = {},
): TemplateLayoutCheckReport {
  const issues: TemplateLayoutIssue[] = [];
  const fields = Array.isArray(fieldsFile?.fields) ? fieldsFile.fields! : [];
  const ruleTables = Array.isArray(options.ruleTables) ? options.ruleTables : [];
  let slotCount = 0;
  let tableCount = 0;
  if (layout) {
    const scan = scanLayout(layout);
    slotCount = scan.slots.length;
    tableCount = scan.tableCount;
    issues.push(...scan.issues);
    issues.push(...checkFieldsAgainstScan(scan, fieldsFile));
    issues.push(...checkRuleTableFills(layout, fields, ruleTables));
  }
  if (Array.isArray(options.extraIssues)) issues.push(...options.extraIssues);

  const entries = [
    ...collectRuleTableTexts(ruleTables),
    ...collectFieldValueTexts(options.values),
  ];
  if (Array.isArray(options.outline)) {
    entries.push(...collectOutlineContentTexts(options.outline));
    const index = buildPageReferenceIndex(options.outline);
    for (const duplicateId of index.duplicateIds) {
      issues.push(createIssue(
        'error',
        'outline_duplicate_id',
        `投标文件目录中节点 ID ${duplicateId} 重复出现，页码锚点书签会重名，请先修正目录节点 ID`,
        { path: 'outline' },
      ));
    }
    for (const entry of entries) {
      for (const problem of validatePageReferenceText(entry.text, index, {
        path: entry.path,
        ...(entry.fieldId ? { fieldId: entry.fieldId } : {}),
        ...(entry.label ? { label: entry.label } : {}),
      })) {
        issues.push(createIssue('error', problem.code, problem.message, {
          ...(problem.path ? { path: problem.path } : {}),
          ...(problem.fieldId ? { fieldId: problem.fieldId } : {}),
        }));
      }
    }
  } else {
    const refCount = entries.reduce((sum, entry) => sum + countPageReferences(entry.text), 0);
    if (refCount > 0) {
      issues.push(createIssue(
        'warning',
        'page_ref_outline_unavailable',
        `未能读取投标文件目录，${refCount} 处页码引用未校验`,
        { path: 'outline' },
      ));
    }
  }
  const pageRefCount = entries.reduce((sum, entry) => sum + countPageReferences(entry.text), 0);
  return buildTemplateLayoutCheckReport(issues, {
    fieldCount: fields.length,
    slotCount,
    tableCount,
    ruleTableCount: ruleTables.length,
    pageRefCount,
  });
}
