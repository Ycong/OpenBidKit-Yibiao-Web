// 商务模板 kind="table" 槽位手工编辑：每个槽位是一张整表（列 + 数据行/分组行），
// 保存时写入 fill-template-fields 的 rule_tables[].slot，与 AI 自动编制结果共用同一数据结构。
import type { BidTemplateFieldDefinition, BidTemplateRuleTableFill } from '../../../shared/api/technical-plan';
import { Button, Input } from '../../../shared/ui/primitives';

export interface TableSlotRowDraft {
  group?: string;
  values?: string[];
}

export interface TableSlotDraft {
  columns: string[];
  rows: TableSlotRowDraft[];
}

const DEFAULT_SLOT_COLUMNS = ['序号', '评审因素', '响应说明', '页码'];

function isTableSlotField(field: BidTemplateFieldDefinition): boolean {
  return String(field.kind || '') === 'table' || field.fill_by === 'table';
}

function savedRowValues(row: BidTemplateRuleTableFill['rows'][number]): string[] {
  if (Array.isArray(row.values)) return row.values.map((value) => String(value ?? ''));
  if (Array.isArray(row.cells)) {
    const values: string[] = [];
    for (const cell of row.cells) values[cell.column] = String(cell.value ?? '');
    return values;
  }
  return [];
}

/** 由字段定义与已保存 rule_tables 初始化每个 table-slot 的编辑草稿。 */
export function createTableSlotDrafts(
  fields: BidTemplateFieldDefinition[],
  savedRuleTables?: BidTemplateRuleTableFill[] | null,
): Record<string, TableSlotDraft> {
  const drafts: Record<string, TableSlotDraft> = {};
  for (const field of fields.filter(isTableSlotField)) {
    const saved = (savedRuleTables || []).find((table) => table.slot === field.id);
    const columns = saved?.columns?.length
      ? saved.columns.map((column, index) => String(column || `列${index + 1}`))
      : [...DEFAULT_SLOT_COLUMNS];
    const rows: TableSlotRowDraft[] = [];
    for (const row of saved?.rows || []) {
      if (row.group !== undefined) {
        rows.push({ group: String(row.group || '') });
        continue;
      }
      const values = savedRowValues(row);
      rows.push({ values: columns.map((_, index) => String(values[index] ?? '')) });
    }
    drafts[field.id] = {
      columns,
      rows: rows.length ? rows : [{ values: columns.map(() => '') }],
    };
  }
  return drafts;
}

/** 将槽位草稿拼成 rule_tables（slot）——只保留有非空内容的行，列名留空时补“列N”。 */
export function buildTableSlotFills(
  fields: BidTemplateFieldDefinition[],
  drafts: Record<string, TableSlotDraft>,
): BidTemplateRuleTableFill[] {
  const fills: BidTemplateRuleTableFill[] = [];
  for (const field of fields.filter(isTableSlotField)) {
    const draft = drafts[field.id];
    if (!draft) continue;
    const columns = draft.columns.map((column, index) => String(column || '').trim() || `列${index + 1}`);
    const rows: BidTemplateRuleTableFill['rows'] = [];
    for (const row of draft.rows || []) {
      if (row.group !== undefined) {
        const group = String(row.group || '').trim();
        if (group) rows.push({ group });
        continue;
      }
      const values = columns.map((_, index) => String(row.values?.[index] ?? '').trim());
      if (values.some(Boolean)) rows.push({ values });
    }
    if (rows.length) fills.push({ slot: field.id, columns, rows });
  }
  return fills;
}

interface BusinessTemplateTableSlotsProps {
  fields: BidTemplateFieldDefinition[];
  drafts: Record<string, TableSlotDraft>;
  disabled?: boolean;
  onChange: (id: string, next: TableSlotDraft) => void;
}

export default function BusinessTemplateTableSlots({ fields, drafts, disabled, onChange }: BusinessTemplateTableSlotsProps) {
  const slotFields = fields.filter(isTableSlotField);
  if (!slotFields.length) return null;
  return (
    <div className="grid gap-3.5">
      {slotFields.map((field) => {
        const draft = drafts[field.id] || { columns: [...DEFAULT_SLOT_COLUMNS], rows: [{ values: DEFAULT_SLOT_COLUMNS.map(() => '') }] };
        const setRow = (index: number, next: TableSlotRowDraft) => {
          onChange(field.id, { ...draft, rows: draft.rows.map((row, rowIndex) => (rowIndex === index ? next : row)) });
        };
        const addDataRow = () => onChange(field.id, { ...draft, rows: [...draft.rows, { values: draft.columns.map(() => '') }] });
        const addGroupRow = () => onChange(field.id, { ...draft, rows: [...draft.rows, { group: '' }] });
        const removeRow = (index: number) => onChange(field.id, { ...draft, rows: draft.rows.filter((_, rowIndex) => rowIndex !== index) });
        const addColumn = () => onChange(field.id, {
          columns: [...draft.columns, `列${draft.columns.length + 1}`],
          rows: draft.rows.map((row) => (row.group !== undefined ? row : { values: [...(row.values || []), ''] })),
        });
        const removeLastColumn = () => {
          if (draft.columns.length <= 1) return;
          const lastIndex = draft.columns.length - 1;
          onChange(field.id, {
            columns: draft.columns.slice(0, lastIndex),
            rows: draft.rows.map((row) => (row.group !== undefined ? row : { values: (row.values || []).slice(0, lastIndex) })),
          });
        };
        const title = (field.section || field.subject || field.name || '新建表格').trim();
        return (
          <section key={field.id} className="overflow-hidden rounded-lg border border-line bg-surface" data-slot-id={field.id}>
            <h3 className="m-0 border-b border-line bg-brand-subtle px-3.5 py-2.5 text-[13px] font-extrabold text-brand">{title} · 新建表格（可手工填写）</h3>
            <p className="m-0 border-b border-brand-subtle px-3.5 py-2 text-xs leading-[1.5] text-ink-secondary">
              {field.name}：在下方表格中直接录入列名、分组标题与数据行；保存后会写入商务模板 Word，与 AI 自动编制结果可互相保留。页码可写 {'{{YBPAGE:目录节点ID}}'}。
            </p>
            <div className="overflow-x-auto px-3.5 pb-3.5 pt-2.5">
              <table className="w-full border-collapse text-xs leading-[1.6]">
                <thead>
                  <tr>
                    {draft.columns.map((column, index) => (
                      <th key={index} className="border border-brand-subtle bg-brand-subtle px-1.5 py-[5px]">
                        <Input
                          type="text"
                          value={column}
                          aria-label={`${title} 第 ${index + 1} 列列名`}
                          disabled={disabled}
                          className="h-[30px] min-w-[96px] rounded-lg border-brand-subtle bg-surface px-2 text-xs font-semibold"
                          onChange={(event) => onChange(field.id, {
                            ...draft,
                            columns: draft.columns.map((item, columnIndex) => (columnIndex === index ? event.target.value : item)),
                          })}
                        />
                      </th>
                    ))}
                    <th className="border border-brand-subtle bg-brand-subtle px-1.5 py-[5px]">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.group !== undefined ? (
                        <td colSpan={draft.columns.length} className="border border-brand-subtle px-1.5 py-[5px] align-middle [overflow-wrap:anywhere]">
                          <Input
                            type="text"
                            value={row.group}
                            placeholder="分组标题（如：一、资格审查）"
                            aria-label={`${title} 第 ${rowIndex + 1} 行分组标题`}
                            disabled={disabled}
                            className="h-[30px] min-w-[96px] rounded-lg border-brand-subtle bg-surface px-2 text-xs"
                            onChange={(event) => setRow(rowIndex, { group: event.target.value })}
                          />
                        </td>
                      ) : draft.columns.map((_, columnIndex) => (
                        <td key={columnIndex} className="border border-brand-subtle bg-brand-subtle p-1 align-middle [overflow-wrap:anywhere]">
                          <Input
                            type="text"
                            value={row.values?.[columnIndex] || ''}
                            aria-label={`${title} 第 ${rowIndex + 1} 行 ${draft.columns[columnIndex] || `列${columnIndex + 1}`}`}
                            disabled={disabled}
                            className="h-[30px] min-w-[96px] rounded-lg border-brand-subtle bg-surface px-2 text-xs"
                            onChange={(event) => {
                              const values = draft.columns.map((__, index) => String(row.values?.[index] || ''));
                              values[columnIndex] = event.target.value;
                              setRow(rowIndex, { values });
                            }}
                          />
                        </td>
                      ))}
                      <td className="border border-brand-subtle px-1.5 py-[5px] align-middle [overflow-wrap:anywhere]">
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          className="h-auto rounded-lg border-brand-subtle bg-surface px-2 py-1 text-xs text-[var(--status-danger)] hover:border-current hover:bg-surface disabled:opacity-[0.45]"
                          onClick={() => removeRow(rowIndex)}
                          disabled={disabled}
                        >
                          删除
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-2 px-3.5 pb-3.5">
              <Button
                variant="outline"
                size="sm"
                type="button"
                className="h-auto rounded-lg border-brand-subtle bg-surface px-2 py-1 text-xs text-brand hover:border-current hover:bg-surface disabled:opacity-[0.45]"
                onClick={addDataRow}
                disabled={disabled}
              >
                + 添加数据行
              </Button>
              <Button
                variant="outline"
                size="sm"
                type="button"
                className="h-auto rounded-lg border-brand-subtle bg-surface px-2 py-1 text-xs text-brand hover:border-current hover:bg-surface disabled:opacity-[0.45]"
                onClick={addGroupRow}
                disabled={disabled}
              >
                + 添加分组标题
              </Button>
              <Button
                variant="outline"
                size="sm"
                type="button"
                className="h-auto rounded-lg border-brand-subtle bg-surface px-2 py-1 text-xs text-brand hover:border-current hover:bg-surface disabled:opacity-[0.45]"
                onClick={addColumn}
                disabled={disabled}
              >
                + 添加列
              </Button>
              <Button
                variant="outline"
                size="sm"
                type="button"
                className="h-auto rounded-lg border-brand-subtle bg-surface px-2 py-1 text-xs text-brand hover:border-current hover:bg-surface disabled:opacity-[0.45]"
                onClick={removeLastColumn}
                disabled={disabled || draft.columns.length <= 1}
              >
                删除最后一列
              </Button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
