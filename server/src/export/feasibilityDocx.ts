// 可行性研究报告专属 Word 内容（移植自桌面 exportService.cjs 的 feasibility 封面/编制说明/
// 附表/插图指引框），插入 Web 现有 docx 导出链路。纯排版辅助，无 I/O。
import {
  AlignmentType,
  BorderStyle,
  PageBreak,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';

const FEASIBILITY_ACCENT = '1A5F7A';
const FEASIBILITY_TABLE_WIDTH = 9000;

export interface FeasibilityExportContext {
  options: Record<string, unknown>;
  projectInfo: Record<string, unknown>;
  includeCover: boolean;
  includeNotes: boolean;
  includeAppendix: boolean;
}

function textOf(value: unknown): string {
  return String(value ?? '').trim();
}

function cleanText(value: unknown): string {
  return String(value ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

export function readFeasibilityExportContext(payload: { feasibility_options?: unknown } | null | undefined): FeasibilityExportContext | null {
  const raw = payload?.feasibility_options;
  if (!raw || typeof raw !== 'object') return null;
  const options = raw as Record<string, unknown>;
  const projectInfo = options.project_info && typeof options.project_info === 'object'
    ? options.project_info as Record<string, unknown>
    : {};
  return {
    options,
    projectInfo,
    includeCover: options.includeCover !== false,
    includeNotes: options.includePreparationNotes !== false,
    includeAppendix: options.includeAppendixTables !== false,
  };
}

export function formatFeasibilityYearMonth(date: Date = new Date()): string {
  return `${date.getFullYear()}年${String(date.getMonth() + 1).padStart(2, '0')}月`;
}

export function displayFeasibilityAppendixValue(value: unknown): string {
  const text = textOf(value);
  return text || '—';
}

function textRun(text: unknown, options: { bold?: boolean; size?: number; color?: string; italics?: boolean; font?: string } = {}): TextRun {
  return new TextRun({
    text: cleanText(text),
    bold: options.bold,
    size: options.size || 22,
    color: options.color || '333333',
    italics: options.italics,
    font: options.font || '宋体',
  });
}

function para(children: TextRun[], options: { alignment?: (typeof AlignmentType)[keyof typeof AlignmentType]; after?: number; before?: number } = {}): Paragraph {
  return new Paragraph({
    children: children.length ? children : [textRun('')],
    alignment: options.alignment,
    spacing: { after: options.after ?? 160, before: options.before ?? 0 },
  });
}

function pageBreakParagraph(): Paragraph {
  return new Paragraph({ children: [new PageBreak()], spacing: { after: 0 } });
}

function tableCell(text: unknown, options: { header?: boolean; width: number; size?: number }): TableCell {
  return new TableCell({
    children: [para([textRun(text, {
      bold: options.header === true,
      size: options.size ?? (options.header ? 20 : 19),
      color: options.header ? 'FFFFFF' : '333333',
    })], { alignment: AlignmentType.CENTER, after: 40 })],
    shading: options.header ? { fill: FEASIBILITY_ACCENT, type: ShadingType.CLEAR } : undefined,
    width: { size: options.width, type: WidthType.DXA },
  });
}

function tableRow(values: unknown[], options: { header?: boolean; columnCount: number }): TableRow {
  const width = Math.floor(FEASIBILITY_TABLE_WIDTH / options.columnCount);
  return new TableRow({
    cantSplit: true,
    tableHeader: options.header ? true : undefined,
    children: values.map((value) => tableCell(value, { header: options.header, width })),
  });
}

function nativeTable(header: string[], rows: unknown[][]): Table {
  return new Table({
    width: { size: FEASIBILITY_TABLE_WIDTH, type: WidthType.DXA },
    rows: [tableRow(header, { header: true, columnCount: header.length }), ...rows.map((row) => tableRow(row, { columnCount: header.length }))],
  });
}

export function buildFeasibilityCoverParagraphs(
  payload: { project_name?: string } | null | undefined,
  feasibility: FeasibilityExportContext,
): Array<Paragraph> {
  const { options, projectInfo } = feasibility;
  const projectName = textOf(payload?.project_name || projectInfo.projectName) || '项目可行性研究报告';
  const constructionUnit = textOf(projectInfo.constructionUnit);
  const preparationUnit = textOf(options.preparationUnit) || constructionUnit || '可行性研究报告编制中心';
  const documentCode = textOf(options.documentCode);
  return [
    para([textRun(textOf(options.securityLevel) || '内部资料 / 普通', { bold: true, size: 20, color: '666666' })], { alignment: AlignmentType.RIGHT, after: 600 }),
    para([textRun(projectName, { bold: true, size: 40, color: FEASIBILITY_ACCENT })], { alignment: AlignmentType.CENTER, after: 300 }),
    para([textRun('可行性研究报告', { bold: true, size: 32, color: '333333' })], { alignment: AlignmentType.CENTER, after: 600 }),
    para([textRun(`（所属行业：${textOf(projectInfo.industry) || '国家标准大纲'}）`, { italics: true, size: 22, color: '666666' })], { alignment: AlignmentType.CENTER, after: 2000 }),
    para([textRun(`项目建设单位：${constructionUnit}`, { size: 24, bold: true })], { alignment: AlignmentType.CENTER, after: 180 }),
    para([textRun(`报告编制单位：${preparationUnit}`, { size: 24 })], { alignment: AlignmentType.CENTER, after: 180 }),
    para([textRun(`文档识别编号：${documentCode}`, { size: 22, color: '666666' })], { alignment: AlignmentType.CENTER, after: 180 }),
    para([textRun(`编制出版日期：${formatFeasibilityYearMonth()}`, { size: 22, color: '666666' })], { alignment: AlignmentType.CENTER, after: 400 }),
    pageBreakParagraph(),
  ];
}

export function buildFeasibilityNotesParagraphs(
  payload: { project_name?: string } | null | undefined,
  feasibility: FeasibilityExportContext,
): Array<Paragraph | Table> {
  const projectName = textOf(payload?.project_name || feasibility.projectInfo.projectName);
  const signatureTable = nativeTable(
    ['编制角色', '人员姓名', '专业职称 / 职务', '签章 / 审核状态'],
    [
      ['项目总负责人', '', '', ''],
      ['技术审定人', '', '', ''],
      ['主要校核人', '', '', ''],
      ['报告主编人', '', '', ''],
    ],
  );
  return [
    para([textRun('一、可行性研究报告编制说明', { bold: true, size: 28, color: FEASIBILITY_ACCENT })], { after: 200 }),
    para([textRun(`1. 本可行性研究报告系针对“${projectName}”项目进行全面技术、经济、社会与生态可行性论证而编制。`, { size: 22 })], { after: 150 }),
    para([textRun('2. 编制依据包括国家发改委《投资项目可行性研究报告编写指南》、行业技术规范、项目单位提供的原始资料以及现场调研数据。', { size: 22 })], { after: 300 }),
    para([textRun('二、项目编制人员责任签发表', { bold: true, size: 28, color: FEASIBILITY_ACCENT })], { after: 200 }),
    signatureTable,
    para([textRun('', { size: 20 })], { after: 400 }),
    pageBreakParagraph(),
  ];
}

export function buildFeasibilityAppendixParagraphs(feasibility: FeasibilityExportContext): Array<Paragraph | Table> {
  const { projectInfo } = feasibility;
  const constructionPeriod = textOf(projectInfo.constructionPeriodYears);
  const operationPeriod = textOf(projectInfo.operationPeriodYears);
  const table = nativeTable(
    ['指标名称', '数值 / 内容', '单位', '备注说明'],
    [
      ['项目名称', displayFeasibilityAppendixValue(projectInfo.projectName), '—', '立项全称'],
      ['建设单位', displayFeasibilityAppendixValue(projectInfo.constructionUnit), '—', '申报主体'],
      ['建设地点', displayFeasibilityAppendixValue(projectInfo.location), '—', '建设区域'],
      ['建设规模', displayFeasibilityAppendixValue(projectInfo.constructionContent), '—', '产能/建设面积'],
      ['建设工期', constructionPeriod ? `${constructionPeriod} 年` : '—', constructionPeriod ? '年' : '—', '施工与调试'],
      ['运营期限', operationPeriod ? `${operationPeriod} 年` : '—', operationPeriod ? '年' : '—', '运营评价期'],
      ['估算总投资', displayFeasibilityAppendixValue(projectInfo.totalInvestment), '万元', '含建设投资及流动资金'],
      ['资金来源', displayFeasibilityAppendixValue(projectInfo.fundingSource), '—', '资本金及融资结构'],
    ],
  );
  return [
    pageBreakParagraph(),
    para([textRun('可研报告附表汇总', { bold: true, size: 30, color: FEASIBILITY_ACCENT })], { after: 300 }),
    para([textRun('附表 1：项目基本情况汇总表', { bold: true, size: 24, color: '333333' })], { after: 150 }),
    table,
    para([textRun('', { size: 18 })], { after: 300 }),
  ];
}

/** 正文插图指引框（桌面 markdown 块引用里的 📸【插图指引】）。 */
export function buildFeasibilityImageGuidanceBox(fullText: string): Array<Paragraph | Table> {
  const text = String(fullText || '').trim();
  const titleMatch = text.match(/(?:📸\s*)?(【[^】]+】[^\n*]*)/);
  const titleText = titleMatch ? titleMatch[1].trim() : '【插图指引】：此处建议插入工程项目图纸/照片';
  let descText = text
    .replace(/📸\s*/g, '')
    .replace(/(?:📸\s*)?【[^】]+】[^\n*]*/g, '')
    .replace(/^\s*[*_说明：:\s]*/g, '')
    .trim();
  if (!descText) {
    descText = '此处请插入相关的工程效果图、现场实景照片、总平面布置图、工艺流程示意图或实施进度甘特图。';
  }
  const cell = new TableCell({
    children: [
      para([
        textRun('📸 ', { font: 'Segoe UI Emoji', size: 21 }),
        textRun(titleText, { bold: true, size: 21, color: FEASIBILITY_ACCENT }),
      ], { after: 100, alignment: AlignmentType.LEFT }),
      para([textRun(`规格建议：横版 16:9 / 建议居中排版 插图说明：${descText}`, { size: 18, color: '475569', italics: true })], { after: 60, alignment: AlignmentType.LEFT }),
    ],
    shading: { fill: 'F0F6FF', type: ShadingType.CLEAR },
    margins: { top: 120, bottom: 120, left: 200, right: 200 },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 6, color: 'C7DCEA' },
      bottom: { style: BorderStyle.SINGLE, size: 6, color: 'C7DCEA' },
      left: { style: BorderStyle.SINGLE, size: 18, color: FEASIBILITY_ACCENT },
      right: { style: BorderStyle.SINGLE, size: 6, color: 'C7DCEA' },
    },
  });
  return [
    new Table({
      width: { size: FEASIBILITY_TABLE_WIDTH, type: WidthType.DXA },
      rows: [new TableRow({ children: [cell], cantSplit: true })],
    }),
    para([textRun('', { size: 12 })], { after: 150 }),
  ];
}
