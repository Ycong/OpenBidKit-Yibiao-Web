// 附表原表规格二次消费：在正文仍提供最新文本的前提下，按 appendix-specs.json 恢复行列合并几何。
// legacy DOCX 与 OpenXML HTML 共用这里的“当前单元格 → 原表合并单元格”映射。
import * as cheerio from 'cheerio';
import type { AppendixSpec, AppendixTable2D } from '../technical-plan/appendixSpecs';

export interface GeneratedTableRowShape {
  cells: Array<{ columnSpan?: number }>;
}

export interface AppendixSpecCellRef {
  generatedRow: number;
  generatedCell: number;
  rowSpan: number;
  colSpan: number;
  /** 原表合并区域首行覆盖到的当前正文单元格（按生成单元格索引去重）。 */
  sources?: Array<{ generatedRow: number; generatedCell: number }>;
}

export interface AppendixSpecTableMapping {
  rows: AppendixSpecCellRef[][];
}

interface PlacedSpecCell {
  specRow: number;
  specCell: number;
  column: number;
  rowSpan: number;
  colSpan: number;
}

function positiveSpan(value: unknown): number {
  const span = Number.parseInt(String(value ?? '1'), 10);
  return Number.isFinite(span) && span > 0 ? span : 1;
}

/**
 * 把原表 rows（仅存合并起点单元格、无 colspan/rowspan 占位）重新放回逻辑网格。
 * 行合并占用后续行的列，后续单元格必须跳过这些列，不能按数组下标直接当作列号。
 */
function placeSpecCells(spec: AppendixTable2D): PlacedSpecCell[][] | null {
  const logicalColumns = positiveSpan(spec.logical_col_count);
  const occupiedUntil = new Map<number, number>();
  const placedRows: PlacedSpecCell[][] = [];
  for (let rowIndex = 0; rowIndex < (spec.rows || []).length; rowIndex += 1) {
    const specRow = spec.rows[rowIndex] || [];
    const placedRow: PlacedSpecCell[] = [];
    let cellIndex = 0;
    let column = 0;
    while (cellIndex < specRow.length) {
      while (column < logicalColumns && Number(occupiedUntil.get(column) || -1) >= rowIndex) {
        column += 1;
      }
      if (column >= logicalColumns) return null;
      const cell = specRow[cellIndex];
      const colSpan = positiveSpan(cell.colspan);
      const rowSpan = positiveSpan(cell.rowspan);
      if (column + colSpan > logicalColumns) return null;
      placedRow.push({ specRow: rowIndex, specCell: cellIndex, column, rowSpan, colSpan });
      if (rowSpan > 1) {
        for (let offset = 0; offset < colSpan; offset += 1) {
          occupiedUntil.set(
            column + offset,
            Math.max(Number(occupiedUntil.get(column + offset) || -1), rowIndex + rowSpan - 1),
          );
        }
      }
      column += colSpan;
      cellIndex += 1;
    }
    if (cellIndex !== specRow.length) return null;
    placedRows.push(placedRow);
  }
  return placedRows;
}

/**
 * 将当前表格（Markdown 渲染后的 HTML 形状）映射到原表合并后的单元格。
 * 优先按逻辑列坐标匹配；若生成表格每行只保留了原表起点单元格，则回退按起点顺序匹配。
 */
export function mapAppendixSpecToGeneratedTable(
  spec: AppendixTable2D,
  generatedRows: GeneratedTableRowShape[],
): { ok: true; mapping: AppendixSpecTableMapping } | { ok: false; reason: string } {
  const specRows = spec?.rows || [];
  if (!specRows.length || !generatedRows.length) {
    return { ok: false, reason: '原表或当前正文表格为空' };
  }
  if (specRows.length !== generatedRows.length) {
    return { ok: false, reason: `行数不一致（原表 ${specRows.length} 行，正文 ${generatedRows.length} 行）` };
  }
  const placedRows = placeSpecCells(spec);
  if (!placedRows) return { ok: false, reason: '原表合并结构无法还原为逻辑网格' };
  const logicalColumns = Math.max(1, positiveSpan(spec.logical_col_count));

  const expandedRows = generatedRows.map((row) => {
    const expanded: number[] = [];
    for (const [cellIndex, cell] of (row.cells || []).entries()) {
      const span = Math.max(1, positiveSpan(cell.columnSpan));
      for (let offset = 0; offset < span; offset += 1) expanded.push(cellIndex);
    }
    return expanded;
  });

  const gridMatches = expandedRows.every((row) => row.length === logicalColumns);
  if (gridMatches) {
    const rows: AppendixSpecCellRef[][] = [];
    for (const placedRow of placedRows) {
      const refs: AppendixSpecCellRef[] = [];
      for (const placed of placedRow) {
        const generatedCell = expandedRows[placed.specRow]?.[placed.column];
        if (generatedCell === undefined) {
          return { ok: false, reason: `第 ${placed.specRow + 1} 行第 ${placed.column + 1} 列在正文中不存在` };
        }
        const sources: Array<{ generatedRow: number; generatedCell: number }> = [];
        const seenSources = new Set<number>();
        for (let offset = 0; offset < placed.colSpan; offset += 1) {
          const coveredCell = expandedRows[placed.specRow]?.[placed.column + offset];
          if (coveredCell === undefined || seenSources.has(coveredCell)) continue;
          seenSources.add(coveredCell);
          sources.push({ generatedRow: placed.specRow, generatedCell: coveredCell });
        }
        refs.push({
          generatedRow: placed.specRow,
          generatedCell,
          rowSpan: placed.rowSpan,
          colSpan: placed.colSpan,
          ...(sources.length > 1 ? { sources } : {}),
        });
      }
      rows.push(refs);
    }
    return { ok: true, mapping: { rows } };
  }

  const originOnly = generatedRows.every((row, rowIndex) => (row.cells || []).length === specRows[rowIndex].length);
  if (originOnly) {
    const rows = placedRows.map((placedRow, rowIndex) => placedRow.map((placed) => ({
      generatedRow: rowIndex,
      generatedCell: placed.specCell,
      rowSpan: placed.rowSpan,
      colSpan: placed.colSpan,
    })));
    return { ok: true, mapping: { rows } };
  }

  return {
    ok: false,
    reason: `列数不一致（原表 ${logicalColumns} 列，正文 ${Math.max(...expandedRows.map((row) => row.length))} 列）`,
  };
}

function tableRowsFromHtml($: cheerio.CheerioAPI, tableNode: any): Array<{
  cells: Array<{ node: any; columnSpan: number }>;
}> {
  return ($(tableNode).find('tr').toArray() as any[])
    .filter((rowNode) => $(rowNode).closest('table').get(0) === tableNode)
    .map((rowNode) => ({
      cells: ($(rowNode).children('th,td').toArray() as any[]).map((cellNode) => ({
        node: cellNode,
        columnSpan: positiveSpan($(cellNode).attr('colspan')),
      })),
    }))
    .filter((row) => row.cells.length);
}

/**
 * 将附录的原表合并结构应用到 Markdown 渲染出的受限 HTML。
 * 只替换合并几何和单元格标签，单元格内容仍取当前正文（允许正文生成/人工修改后的最新值）。
 */
export function applyAppendixSpecsToHtml(
  html: string,
  spec: AppendixSpec,
  warnings: string[] = [],
  label = '',
): string {
  const specTables = Array.isArray(spec?.tables_2d) ? spec.tables_2d : [];
  if (!specTables.length || !String(html || '').trim()) return html;
  const $ = cheerio.load(html, null, false);
  const tableNodes = $('table').toArray();
  for (let tableIndex = 0; tableIndex < tableNodes.length && tableIndex < specTables.length; tableIndex += 1) {
    const tableNode = tableNodes[tableIndex];
    const specTable = specTables[tableIndex];
    const rows = tableRowsFromHtml($, tableNode);
    const mappingResult = mapAppendixSpecToGeneratedTable(specTable, rows);
    if (!mappingResult.ok) {
      const where = label ? `附表小节 ${label}` : '附表小节';
      warnings.push(`${where} 第 ${tableIndex + 1} 张表格与原表结构不一致（${mappingResult.reason}），未应用原表合并结构。`);
      continue;
    }
    const headerRowCount = Math.min(
      Math.max(1, positiveSpan(specTable.header_row_count)),
      mappingResult.mapping.rows.length,
    );
    const rowHtml = mappingResult.mapping.rows.map((refs, rowIndex) => {
      const cells = refs.map((ref) => {
        const sourceRefs = ref.sources?.length
          ? ref.sources
          : [{ generatedRow: ref.generatedRow, generatedCell: ref.generatedCell }];
        const sourceHtmls: string[] = [];
        const seenSourceText = new Set<string>();
        for (const sourceRef of sourceRefs) {
          const sourceNode = rows[sourceRef.generatedRow]?.cells?.[sourceRef.generatedCell]?.node;
          if (!sourceNode) continue;
          const sourceText = $(sourceNode).text().replace(/\s+/g, ' ').trim();
          if (seenSourceText.has(sourceText)) continue;
          seenSourceText.add(sourceText);
          const sourceHtml = $(sourceNode).html() || '';
          if (sourceHtml.trim()) sourceHtmls.push(sourceHtml);
        }
        const tag = rowIndex < headerRowCount ? 'th' : 'td';
        const attrs = [
          ref.rowSpan > 1 ? ` rowspan="${ref.rowSpan}"` : '',
          ref.colSpan > 1 ? ` colspan="${ref.colSpan}"` : '',
        ].join('');
        return `<${tag}${attrs}>${sourceHtmls.join('<br>')}</${tag}>`;
      }).filter(Boolean);
      return cells.length ? `<tr>${cells.join('')}</tr>` : '';
    }).filter(Boolean);
    if (!rowHtml.length) continue;
    // 原表行合并可能跨表头/表体，这里统一输出 tbody，标签 th 保留表头语义，避免 C# 转换器跨 thead/tbody 合并不稳定。
    const replacement = `<table><tbody>${rowHtml.join('')}</tbody></table>`;
    $(tableNode).replaceWith(replacement);
  }
  return $.root().html() || html;
}
