// 工程附表原表二维规格抽取（移植自桌面 outlineFormatExtraction.cjs）：
// 用目录节点的 source 原文区间，从 Word 原件 XML 或带行号 Markdown 中摘出段落与二维表格，
// 结果按稳定 node_id 索引，由正文生成（v2/legacy）按节点读取并注入提示词。
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import * as cheerio from 'cheerio';
import { APPENDIX_SPEC_CONTENT_MODES, collectOutlineLeaves } from './outlineModes';
import { MARKDOWN_STRUCTURE_FILE, normalizeSourcePath, type TenderStructure } from './outlineNodeClassification';

export const APPENDIX_SPECS_FILE = 'appendix-specs.json';

export interface AppendixTableCell {
  text: string;
  rowspan: number;
  colspan: number;
}

export interface AppendixTable2D {
  rows: AppendixTableCell[][];
  logical_col_count: number;
  header_row_count: number;
  has_total_row: boolean;
}

export interface AppendixSpec {
  node_id: string;
  original_title: string;
  raw_text: string;
  tables_2d: AppendixTable2D[];
}

export type AppendixSpecs = Record<string, AppendixSpec>;

interface OutlineSource {
  start?: number;
  end?: number;
  source?: string;
}

interface ParsedDocxBody {
  $: cheerio.CheerioAPI;
  children: any[];
}

function xmlLocalName(node: any): string {
  return String(node?.tagName || node?.name || '').split(':').pop() || '';
}

function xmlAttr($el: any, attrName: string): string | undefined {
  const attribs = $el?.[0]?.attribs || {};
  if (attribs[attrName] !== undefined) return attribs[attrName];
  const suffix = `:${attrName}`;
  const foundKey = Object.keys(attribs).find((key) => key.endsWith(suffix));
  return foundKey ? attribs[foundKey] : undefined;
}

function extractOoxmlParagraphText($: cheerio.CheerioAPI, pEl: any): string {
  const parts: string[] = [];
  const walk = (nodes: any[]): void => {
    for (const node of nodes || []) {
      if (node?.type !== 'tag') continue;
      const name = xmlLocalName(node);
      if (name === 't') {
        parts.push($(node).text());
      } else if (name === 'tab') {
        parts.push(' ');
      } else if (name === 'br' || name === 'cr') {
        parts.push('\n');
      } else if (node.children?.length) {
        walk(node.children);
      }
    }
  };
  walk(pEl?.children || []);
  return parts.join('').replace(/[ \t]+/g, ' ').trim();
}

/** 解析 OpenXML <w:tbl> 为真实二维网格（保留 colspan、rowspan、空白子表头列及预置合计行）。 */
export function parseOoxmlTable2D($: cheerio.CheerioAPI, tblEl: any): AppendixTable2D {
  const trEls = $(tblEl).children().toArray().filter((el) => xmlLocalName(el) === 'tr');
  const rows: AppendixTableCell[][] = [];
  const activeVmergeByCol = new Map<number, AppendixTableCell | null>();
  const explicitHeaderFlags: boolean[] = [];
  let logicalColCount = 0;

  for (const trEl of trEls) {
    const trChildren = $(trEl).children().toArray();
    const trPr = trChildren.find((el) => xmlLocalName(el) === 'trPr');
    const isExplicitHeader = Boolean(
      trPr && $(trPr).children().toArray().some((el) => {
        if (xmlLocalName(el) !== 'tblHeader') return false;
        const val = String(xmlAttr($(el), 'val') || '').toLowerCase();
        return val !== '0' && val !== 'false' && val !== 'off';
      }),
    );
    explicitHeaderFlags.push(isExplicitHeader);

    const tcEls = trChildren.filter((el) => xmlLocalName(el) === 'tc');
    const rowCells: AppendixTableCell[] = [];
    let col = 0;
    if (trPr) {
      const gridBeforeEl = $(trPr).children().toArray().find((el) => xmlLocalName(el) === 'gridBefore');
      const beforeCols = gridBeforeEl ? Number.parseInt(String(xmlAttr($(gridBeforeEl), 'val') || '0'), 10) : 0;
      if (beforeCols > 0) col += beforeCols;
    }

    let lastHmergeOrigin: AppendixTableCell | null = null;
    for (const tcEl of tcEls) {
      const tcChildren = $(tcEl).children().toArray();
      const tcPr = tcChildren.find((el) => xmlLocalName(el) === 'tcPr');
      const tcPrChildren = tcPr ? $(tcPr).children().toArray() : [];
      const gridSpanEl = tcPrChildren.find((el) => xmlLocalName(el) === 'gridSpan');
      const parsedSpan = gridSpanEl ? Number.parseInt(String(xmlAttr($(gridSpanEl), 'val') || '1'), 10) : 1;
      const colspan = Number.isFinite(parsedSpan) && parsedSpan > 1 ? parsedSpan : 1;

      const hMergeEl = tcPrChildren.find((el) => xmlLocalName(el) === 'hMerge');
      const hMergeVal = hMergeEl ? String(xmlAttr($(hMergeEl), 'val') || 'continue').toLowerCase() : '';
      if (hMergeEl && hMergeVal !== 'restart' && lastHmergeOrigin) {
        lastHmergeOrigin.colspan += colspan;
        col += colspan;
        logicalColCount = Math.max(logicalColCount, col);
        continue;
      }

      const vMergeEl = tcPrChildren.find((el) => xmlLocalName(el) === 'vMerge');
      const vMergeVal = vMergeEl ? String(xmlAttr($(vMergeEl), 'val') || 'continue').toLowerCase() : '';
      if (vMergeEl && vMergeVal !== 'restart') {
        const origin = activeVmergeByCol.get(col);
        if (origin) {
          origin.rowspan += 1;
          col += colspan;
          logicalColCount = Math.max(logicalColCount, col);
          continue;
        }
      }

      const paragraphTexts = tcChildren
        .filter((el) => xmlLocalName(el) === 'p')
        .map((pEl) => extractOoxmlParagraphText($, pEl))
        .filter(Boolean);
      const cellText = paragraphTexts.join(' ').replace(/\s+/g, ' ').trim();
      const cellSpec: AppendixTableCell = { text: cellText, rowspan: 1, colspan };
      rowCells.push(cellSpec);
      lastHmergeOrigin = hMergeEl && hMergeVal === 'restart' ? cellSpec : null;

      for (let c = col; c < col + colspan; c += 1) {
        if (vMergeEl && vMergeVal === 'restart') {
          activeVmergeByCol.set(c, c === col ? cellSpec : null);
        } else {
          activeVmergeByCol.delete(c);
        }
      }
      col += colspan;
      logicalColCount = Math.max(logicalColCount, col);
    }
    rows.push(rowCells);
  }

  let headerRowCount = 0;
  while (headerRowCount < explicitHeaderFlags.length && explicitHeaderFlags[headerRowCount]) {
    headerRowCount += 1;
  }
  if (headerRowCount === 0 && rows.length > 0) {
    const firstRowMaxSpan = rows[0].reduce((max, cell) => Math.max(max, cell.rowspan || 1), 1);
    headerRowCount = Math.min(rows.length, firstRowMaxSpan);
  }

  const hasTotalRow = rows.slice(headerRowCount).some((row) => {
    const firstNonEmpty = row.map((cell) => cell.text.trim()).find(Boolean) || '';
    return /^(合\s*计|总\s*计|小\s*计)/.test(firstNonEmpty);
  });

  return {
    rows,
    logical_col_count: logicalColCount,
    header_row_count: headerRowCount,
    has_total_row: hasTotalRow,
  };
}

/** 从带行号 Markdown 切片中解析管道表格与表外原文说明。 */
export function parseMarkdownAppendixSlice(lines: string[]): { raw_text: string; tables_2d: AppendixTable2D[] } {
  const tables2d: AppendixTable2D[] = [];
  const rawTextLines: string[] = [];
  let index = 0;
  const isPipeRow = (line: string): boolean => /^\|.*\|$/.test(line.trim());
  const isSeparatorRow = (line: string): boolean => /^\|[\s:|-]+\|$/.test(line.trim()) && line.includes('-');
  const splitPipeCells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());

  while (index < lines.length) {
    if (isPipeRow(lines[index]) && index + 1 < lines.length && isSeparatorRow(lines[index + 1])) {
      const headerCells = splitPipeCells(lines[index]).map((text) => ({ text, rowspan: 1, colspan: 1 }));
      const rows: AppendixTableCell[][] = [headerCells];
      let logicalColCount = headerCells.length;
      index += 2;
      while (index < lines.length && isPipeRow(lines[index])) {
        if (!isSeparatorRow(lines[index])) {
          const rowCells = splitPipeCells(lines[index]).map((text) => ({ text, rowspan: 1, colspan: 1 }));
          logicalColCount = Math.max(logicalColCount, rowCells.length);
          rows.push(rowCells);
        }
        index += 1;
      }
      const hasTotalRow = rows.slice(1).some((row) => {
        const firstNonEmpty = row.map((cell) => cell.text).find(Boolean) || '';
        return /^(合\s*计|总\s*计|小\s*计)/.test(firstNonEmpty);
      });
      tables2d.push({
        rows,
        logical_col_count: logicalColCount,
        header_row_count: 1,
        has_total_row: hasTotalRow,
      });
      continue;
    }
    if (lines[index].trim()) rawTextLines.push(lines[index].trim());
    index += 1;
  }

  return {
    raw_text: rawTextLines.join('\n'),
    tables_2d: tables2d,
  };
}

function loadDocxBody(absPath: string): ParsedDocxBody | null {
  try {
    if (!fs.existsSync(absPath)) return null;
    const zip = new AdmZip(absPath);
    const entry = zip.getEntry('word/document.xml');
    const xml = entry ? entry.getData().toString('utf8') : '';
    if (!xml) return null;
    const $ = cheerio.load(xml, { xmlMode: true });
    const bodyEl = $('*').toArray().find((el) => xmlLocalName(el) === 'body');
    const children = bodyEl ? $(bodyEl).children().toArray() : [];
    return { $, children };
  } catch {
    return null;
  }
}

/**
 * 按目录叶子 source 区间抽取工程附表原表规格。
 * workspaceDir 为项目工作区根目录；docx 的 units key 是相对该目录的原件路径。
 */
export function extractAppendixSpecs(
  selectedOutline: unknown[],
  tenderStructure: TenderStructure | null | undefined,
  workspaceDir: string,
): AppendixSpecs {
  const outlineItems = Array.isArray(selectedOutline) ? selectedOutline as Array<Record<string, unknown>> : [];
  const appendixLeaves = collectOutlineLeaves(outlineItems)
    .map(({ item }) => item)
    .filter((item) => APPENDIX_SPEC_CONTENT_MODES.has(String(item.content_mode ?? item.contentMode ?? '')));
  if (!appendixLeaves.length || !tenderStructure?.units?.size) return {};

  const docxCache = new Map<string, ParsedDocxBody | null>();
  const loadDocxBodyCached = (key: string): ParsedDocxBody | null => {
    if (docxCache.has(key)) return docxCache.get(key) || null;
    const parsed = loadDocxBody(path.resolve(workspaceDir, key));
    docxCache.set(key, parsed);
    return parsed;
  };

  let markdownLinesCache: Map<number, string> | null = null;
  const loadMarkdownLines = (): Map<number, string> => {
    if (markdownLinesCache) return markdownLinesCache;
    const fileEntry = (tenderStructure.files || []).find((file) => file.path === MARKDOWN_STRUCTURE_FILE);
    const byLine = new Map<number, string>();
    for (const rawLine of String(fileEntry?.content || '').split(/\r?\n/)) {
      const matched = rawLine.match(/^L0*(\d+)(?:\s*\[\d+\/\d+\])?\s*\|\s?(.*)$/);
      if (!matched) continue;
      const lineNo = Number(matched[1]);
      byLine.set(lineNo, (byLine.get(lineNo) || '') + matched[2]);
    }
    markdownLinesCache = byLine;
    return byLine;
  };

  const specs: AppendixSpecs = {};
  for (const leaf of appendixLeaves) {
    const anchor = leaf.source as OutlineSource | null | undefined;
    if (!anchor) continue;
    const key = anchor.source
      ? normalizeSourcePath(anchor.source)
      : (tenderStructure.units.size === 1 ? tenderStructure.units.keys().next().value || '' : '');
    if (!key || !tenderStructure.units.has(key)) continue;
    const nodeId = String(leaf.id ?? leaf.node_id ?? '').trim();
    if (!nodeId) continue;
    const start = Number(anchor.start);
    const end = Number(anchor.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    if (key === MARKDOWN_STRUCTURE_FILE) {
      const byLine = loadMarkdownLines();
      const sliceLines: string[] = [];
      for (let lineNo = start; lineNo < end; lineNo += 1) {
        if (byLine.has(lineNo)) sliceLines.push(byLine.get(lineNo) || '');
      }
      const parsedMd = parseMarkdownAppendixSlice(sliceLines);
      specs[nodeId] = {
        node_id: nodeId,
        original_title: sliceLines[0] || String(leaf.title || ''),
        raw_text: parsedMd.raw_text,
        tables_2d: parsedMd.tables_2d,
      };
      continue;
    }

    const docx = loadDocxBodyCached(key);
    if (!docx) continue;
    const { $, children } = docx;
    const sliceBlocks = children.slice(Math.max(0, start), Math.min(children.length, end));
    const tables2d: AppendixTable2D[] = [];
    const textLines: string[] = [];
    let originalTitle = '';

    const inspectBlock = (blockEl: any): void => {
      const name = xmlLocalName(blockEl);
      if (name === 'tbl') {
        tables2d.push(parseOoxmlTable2D($, blockEl));
        return;
      }
      if (name === 'p') {
        const text = extractOoxmlParagraphText($, blockEl);
        if (text) {
          if (!originalTitle) originalTitle = text;
          textLines.push(text);
        }
        return;
      }
      if (name === 'sdt') {
        const contentEl = $(blockEl).children().toArray().find((el) => xmlLocalName(el) === 'sdtContent');
        if (contentEl) $(contentEl).children().toArray().forEach(inspectBlock);
      }
    };
    sliceBlocks.forEach(inspectBlock);

    specs[nodeId] = {
      node_id: nodeId,
      original_title: originalTitle || String(leaf.title || ''),
      raw_text: textLines.join('\n'),
      tables_2d: tables2d,
    };
  }
  return specs;
}
