// 商务模板规则表填写（Web 切片）：从 read-template-layout 的表格块中找出含 fill_by="rule" 字段的规则表，
// 按原表格行列渲染可编辑单元格；保存时拼成 fill-template-fields 的 rule_tables（RuleTableWriter 原地填写）。
// 当前只支持原表已有行的原地填写，未填写内容的新增行/表格位置仍留给后续规则和页码自动编制。
import type { BidTemplateFieldDefinition, BidTemplateLayout, BidTemplateLayoutBlock, BidTemplateRuleTableFill } from '../../../shared/api/technical-plan';
import { Input } from '../../../shared/ui/primitives';

export interface TemplateRuleTableDraft {
  text: string;
  selected: string[];
  option: string;
  image: string;
}

export interface RuleTableRowCell {
  column: number;
  colSpan?: number;
  rowSpan?: number;
  text: string;
  /** 该单元格中属于规则表的字段 id（通常只有一个）。 */
  fieldIds: string[];
}

export interface RuleTableRow {
  rowNumber: number;
  cells: RuleTableRowCell[];
}

export interface RuleTableStructure {
  key: string;
  title: string;
  fieldIds: string[];
  rows: RuleTableRow[];
  columns: number[];
  borders: boolean;
}

interface CollectContext {
  ruleFieldIds: Set<string>;
  fieldsById: Map<string, BidTemplateFieldDefinition>;
}

function collectCellContent(blocks: BidTemplateLayoutBlock[], ctx: CollectContext, textParts: string[], fieldIds: string[]) {
  const visit = (list: BidTemplateLayoutBlock[]) => {
    for (const block of list) {
      if (block.type === 'paragraph') {
        if (block.label) textParts.push(block.label);
        for (const segment of block.segments || []) {
          if (segment.field_id) {
            if (ctx.ruleFieldIds.has(segment.field_id)) fieldIds.push(segment.field_id);
            else textParts.push(`〔${ctx.fieldsById.get(segment.field_id)?.name || segment.field_id}〕`);
          } else if (segment.break) textParts.push('\n');
          else if (segment.tab) textParts.push('\t');
          else if (segment.text) textParts.push(segment.text);
        }
      } else if (block.type === 'field' && block.field_id) {
        if (ctx.ruleFieldIds.has(block.field_id)) fieldIds.push(block.field_id);
        else textParts.push(`〔${ctx.fieldsById.get(block.field_id)?.name || block.field_id}〕`);
        if (block.blocks) visit(block.blocks);
      } else if (block.type === 'table') {
        // 嵌套表很少见：不在此切片展开，保留字段可编辑性。
        for (const row of block.rows || []) {
          for (const cell of row.cells || []) visit(cell.blocks || []);
        }
      }
    }
  };
  visit(blocks);
}

/** 从版式里提取含 rule 字段的表格结构（按文档顺序）。 */
export function collectRuleTables(layout: BidTemplateLayout | null, fields: BidTemplateFieldDefinition[]): RuleTableStructure[] {
  if (!layout) return [];
  const ctx: CollectContext = {
    ruleFieldIds: new Set(fields.filter((field) => field.fill_by === 'rule').map((field) => field.id)),
    fieldsById: new Map(fields.map((field) => [field.id, field])),
  };
  if (!ctx.ruleFieldIds.size) return [];
  const tables: RuleTableStructure[] = [];

  const collect = (blocks: BidTemplateLayoutBlock[]) => {
    for (const block of blocks) {
      if (block.type === 'field' && block.blocks) {
        collect(block.blocks);
        continue;
      }
      if (block.type !== 'table') continue;
      const rowCells: RuleTableRow[] = [];
      const tableFieldIds: string[] = [];
      for (const [rowIndex, row] of (block.rows || []).entries()) {
        let runningColumn = 0;
        const cells: RuleTableRowCell[] = [];
        for (const cell of row.cells || []) {
          const column = typeof cell.column === 'number' ? cell.column : runningColumn;
          runningColumn = column + Math.max(1, cell.col_span || 1);
          const textParts: string[] = [];
          const fieldIds: string[] = [];
          collectCellContent(cell.blocks || [], ctx, textParts, fieldIds);
          for (const fieldId of fieldIds) {
            if (!tableFieldIds.includes(fieldId)) tableFieldIds.push(fieldId);
          }
          cells.push({
            column,
            colSpan: cell.col_span,
            rowSpan: cell.row_span,
            text: textParts.join('').trim(),
            fieldIds,
          });
        }
        rowCells.push({ rowNumber: rowIndex + 1, cells });
      }
      if (!tableFieldIds.length) continue;
      const firstField = ctx.fieldsById.get(tableFieldIds[0]);
      tables.push({
        key: `rule-table-${block.index ?? tables.length}`,
        title: (firstField?.section || firstField?.subject || '规则和页码表').trim(),
        fieldIds: tableFieldIds,
        rows: rowCells,
        columns: block.columns || [],
        borders: block.borders !== false,
      });
    }
  };
  collect(layout.blocks || []);
  return tables;
}

/** 把规则表草稿拼成 rule_tables：仅提交有填写内容的行，按原表行号 from 原地填写。 */
export function buildRuleTableFills(tables: RuleTableStructure[], drafts: Record<string, TemplateRuleTableDraft>): BidTemplateRuleTableFill[] {
  const fills: BidTemplateRuleTableFill[] = [];
  for (const table of tables) {
    const rows: BidTemplateRuleTableFill['rows'] = [];
    for (const row of table.rows) {
      const cells: Array<{ column: number; value: string }> = [];
      for (const cell of row.cells) {
        for (const fieldId of cell.fieldIds) {
          const value = (drafts[fieldId]?.text || '').trim();
          if (value) cells.push({ column: cell.column, value });
        }
      }
      if (cells.length) rows.push({ from: row.rowNumber, cells });
    }
    if (rows.length) fills.push({ field_ids: table.fieldIds, rows });
  }
  return fills;
}

/** 从已保存（AI 或手工）的 rule_tables 反推模板原表行各规则字段的草稿值，供对话框回显编辑。 */
export function extractRuleTableDraftValues(tables: RuleTableStructure[], fills: BidTemplateRuleTableFill[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const fill of fills || []) {
    if (fill.slot) continue;
    const ids = new Set(fill.field_ids || []);
    const table = tables.find((item) => item.fieldIds.every((id) => ids.has(id)));
    if (!table) continue;
    for (const row of fill.rows || []) {
      if (typeof row.from !== 'number') continue;
      const structureRow = table.rows.find((item) => item.rowNumber === row.from);
      if (!structureRow) continue;
      for (const cell of row.cells || []) {
        const structureCell = structureRow.cells.find((item) => item.column === cell.column && item.fieldIds.length);
        if (!structureCell) continue;
        for (const fieldId of structureCell.fieldIds) {
          if (!(fieldId in values)) values[fieldId] = cell.value;
        }
      }
    }
  }
  return values;
}

interface BusinessTemplateRuleTablesProps {
  tables: RuleTableStructure[];
  fields: BidTemplateFieldDefinition[];
  drafts: Record<string, TemplateRuleTableDraft>;
  disabled?: boolean;
  onDraftChange: (id: string, patch: Partial<TemplateRuleTableDraft>) => void;
}

export default function BusinessTemplateRuleTables({ tables, fields, drafts, disabled, onDraftChange }: BusinessTemplateRuleTablesProps) {
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  return (
    <div className="grid gap-3.5">
      {tables.map((table) => (
        <section key={table.key} className="overflow-hidden rounded-lg border border-line bg-surface">
          <h3 className="m-0 border-b border-line bg-brand-subtle px-3.5 py-2.5 text-[13px] font-extrabold text-brand">{table.title} · 规则表</h3>
          <p className="m-0 border-b border-brand-subtle px-3.5 py-2 text-xs leading-[1.5] text-ink-secondary">按原表行列填写规则和页码内容；只提交已填写的行，未填写的空白数据行会在回填时删除。页码引用写成 {'{{YBPAGE:目录节点ID}}'} 或 {'{{YBPAGE:目录节点ID|text}}'}。</p>
          <div className="overflow-x-auto px-3.5 pb-3.5 pt-2.5">
            <table className="w-full border-collapse text-xs leading-[1.6]">
              {table.columns.length > 0 && (
                <colgroup>
                  {table.columns.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}
                </colgroup>
              )}
              <tbody>
                {table.rows.map((row) => (
                  <tr key={row.rowNumber}>
                    {row.cells.map((cell, cellIndex) => (
                      <td
                        key={cellIndex}
                        colSpan={cell.colSpan}
                        rowSpan={cell.rowSpan}
                        className={`align-middle [overflow-wrap:anywhere] ${
                          cell.fieldIds.length
                            ? 'border border-brand-subtle bg-brand-subtle p-1'
                            : `border px-1.5 py-[5px] ${table.borders ? 'border-brand-subtle' : 'border-transparent'}`
                        }`}
                      >
                        {cell.fieldIds.length ? (
                          cell.fieldIds.map((fieldId) => {
                            const field = fieldsById.get(fieldId);
                            return (
                              <Input
                                key={fieldId}
                                type="text"
                                value={drafts[fieldId]?.text || ''}
                                placeholder={field?.name || ''}
                                aria-label={`${table.title} 第 ${row.rowNumber} 行 ${field?.name || fieldId}`}
                                title={field?.instruction || field?.name}
                                disabled={disabled}
                                onChange={(event) => onDraftChange(fieldId, { text: event.target.value })}
                                className="h-[30px] min-w-[96px] rounded-lg border-brand-subtle bg-surface px-2 text-xs"
                              />
                            );
                          })
                        ) : (
                          cell.text
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}
