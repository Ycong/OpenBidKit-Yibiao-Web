// OpenXmlHelper 整本导出链路（Web 版）。
//
// 与现有 docxBuilder（docx 库 TS 实现）并存：
//  - docxBuilder 负责技术方案（aligned 模式）导出，保留原有行为；
//  - 本模块在 OpenXmlHelper 可用且项目为完整投标文件/商务标独立成册（或已抽取商务模板）时启用，
//    把大纲 + 正文 Markdown 组装成受限 HTML，交给 C# render-restricted-html-docx(whole_document)：
//      · 商务模板章节以 <section data-yb-business-chapter> 占位，由 C# 按模版原样并入；
//      · 技术方案叶子由 Markdown 渲染为受限 HTML（图片转 data-yb-asset-ref）；
//      · 目录生成叶子输出 <p>YIBIAOTOC</p>，由 C# 生成 Word 目录域。
//  - 目录与页码引用：用 Playwright + @docx-editor.dev/core 测量 Word 布局页码并回填（见 pageNumbers.ts）。
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import * as cheerio from 'cheerio';
import { renderMarkdownHtml } from './markdown';
import { applyAppendixSpecsToHtml } from './appendixSpecTable';
import { sanitizeFilename, formatExportTimestampMinute, type ExportWordPayload } from './format';
import { getOpenXmlHelperService, type OpenXmlHelperService } from '../openxml/service';
import { fillExportPageNumbers, type ExportPageAnchor, type ExportTocEntry } from './pageNumbers';
import { collectPageReferenceIds } from './pageReferences';
import { isHtmlBodyContentMode } from '../technical-plan/outlineModes';
import {
  createBidTemplateService,
  hasBidTemplateFiles,
  type BidTemplateChapterMeta,
} from '../technical-plan/bidTemplate';
import { formatTemplateLayoutIssues } from '../technical-plan/templateLayoutCheck';
import type { AppendixSpecs } from '../technical-plan/appendixSpecs';
import type { PrismaClient } from '@prisma/client';

export { collectPageReferenceIds } from './pageReferences';

export interface AssembledWholeDocument {
  html: string;
  warnings: string[];
  tocId: string | null;
  businessChapterIds: string[];
  leafCount: number;
  htmlSectionCount: number;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 把 Markdown/HTML 中的图片地址转换为 OpenXmlHelper 可读取的工作区相对路径。 */
export function toWorkspaceAssetRef(source: string): string | null {
  const raw = String(source || '').trim();
  if (!raw) return null;
  if (/^(https?:|data:|blob:|file:)/i.test(raw)) return null;
  let relative = raw;
  if (/^yibiao-asset:\/\//i.test(raw)) {
    relative = raw.replace(/^yibiao-asset:\/\//i, '');
  }
  relative = relative.replace(/[?#].*$/, '');
  const segments = relative.split('/').filter(Boolean).map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  });
  if (!segments.length) return null;
  if (segments.some((segment) => segment === '..' || segment === '.' || segment.includes('..') || segment.includes('\\') || segment.includes('/') || segment.includes(':'))) {
    return null;
  }
  return segments.join('/');
}

async function markdownToRestrictedHtml(markdown: string, warnings: string[], label: string): Promise<string> {
  const raw = await renderMarkdownHtml(markdown, { allowRawHtml: true });
  const $ = cheerio.load(raw, null, false);
  $('img').each((_index, element) => {
    const src = $(element).attr('src') || '';
    const reference = toWorkspaceAssetRef(src);
    if (!reference) {
      warnings.push(`小节 ${label} 有图片无法导出（${src ? '不支持的图片地址' : '缺少图片地址'}），已用文字标出`);
      $(element).replaceWith('<p><em>【图片无法导出】</em></p>');
      return;
    }
    $(element).attr('data-yb-asset-ref', reference);
    $(element).attr('data-yb-fit', 'contain');
    $(element).removeAttr('src');
  });
  return $.root().html() || '';
}

interface AssembleOptions {
  businessChapterIds?: Set<string>;
  /** 规则表/商务字段值中页码引用到的目录节点 ID（正文里的 {{YBPAGE:…}} 也会自动收集）。 */
  referencedNodeIds?: Iterable<string>;
  /** 工程附表原表规格（按节点 ID）：导出时恢复行/列合并几何，文本仍取当前正文。 */
  appendixSpecs?: AppendixSpecs | null;
}

interface FlatOutlineEntry {
  item: Record<string, unknown>;
  level: number;
  id: string;
  number: string;
  front: boolean;
  coverPage: boolean;
  children: Array<Record<string, unknown>>;
}

/**
 * 按大纲顺序组装整本导出的受限 HTML（纯组装，不调用 C#）。
 *  - 有 children 的节点只输出标题，子节点随后按扁平顺序输出；
 *  - 叶子若是商务模板章节 → 输出空的 business section 占位（锚点写在 section 属性上）；
 *  - directory-generate 叶子 → 输出 <p>YIBIAOTOC</p>（仅第一个）；
 *  - 技术正文叶子（ai-generate / engineering-appendix）→ 标题 + Markdown 转 HTML；
 *  - 其余非商务叶子（未抽取模板时）→ 标题 + 待填写占位；
 *  - 被 {{YBPAGE:节点ID}} 引用的小节在标题前/子树末输出 YIBIAOANCHOR 标记段落，由转换器换成页码书签。
 */
export async function assembleWholeDocumentHtml(
  outline: Array<Record<string, unknown>>,
  options: AssembleOptions = {},
): Promise<AssembledWholeDocument> {
  const businessChapterIds = options.businessChapterIds || new Set<string>();
  const warnings: string[] = [];
  type HtmlRange = { kind: 'html'; html: string; coverPage: boolean };
  type BusinessRange = {
    kind: 'business';
    id: string;
    title: string;
    level: number;
    number: string;
    front: boolean;
    coverPage: boolean;
    anchorStart: string[];
    anchorEnd: string[];
  };
  const ranges: Array<HtmlRange | BusinessRange> = [];
  let tocId: string | null = null;
  let leafCount = 0;
  let htmlSectionCount = 0;

  // 编号与前置页规则对齐桌面 numberOutline()：
  // 顶层存在目录生成叶子时，该节点及其之前的一级节点（含子树）作为前置页不编号，后续正文从 1 起编；
  // 目录生成叶子自身始终不编号；顶层目录节点之前的一级节点及其子树为封面页（不显示页眉页脚与页码）。
  const outlineItems = Array.isArray(outline) ? outline as Array<Record<string, unknown>> : [];
  const childrenOf = (item: Record<string, unknown>) => (Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : []);
  const isDirectoryLeaf = (item: Record<string, unknown>) => !childrenOf(item).length
    && String(item.contentMode ?? item.content_mode) === 'directory-generate';
  const tocTopIndex = outlineItems.findIndex(isDirectoryLeaf);
  const nodeMeta = new Map<Record<string, unknown>, { number: string; front: boolean; coverPage: boolean }>();
  const assignNumbers = (
    nodes: Array<Record<string, unknown>>,
    parentPrefix: string,
    isFrontSubtree: boolean,
    coverSubtree: boolean,
    depth: number,
  ): void => {
    let seq = 0;
    nodes.forEach((item, index) => {
      const topLevel = depth === 0;
      const front = isFrontSubtree || (topLevel && tocTopIndex >= 0 && index <= tocTopIndex);
      const coverPage = coverSubtree || (topLevel && tocTopIndex > 0 && index < tocTopIndex);
      const skipNumber = front || isDirectoryLeaf(item);
      let number = '';
      if (!skipNumber) {
        seq += 1;
        number = parentPrefix ? `${parentPrefix}.${seq}` : String(seq);
      }
      nodeMeta.set(item, { number, front, coverPage });
      const children = childrenOf(item);
      if (children.length) assignNumbers(children, number, front, coverPage, depth + 1);
    });
  };
  assignNumbers(outlineItems, '', false, false, 0);

  // 扁平化目录顺序，便于计算被引用小节（含其整棵子树）的起始与结束条目。
  const flat: FlatOutlineEntry[] = [];
  const flatten = (items: Array<Record<string, unknown>>, level: number): void => {
    for (const item of items) {
      const meta = nodeMeta.get(item) || { number: '', front: false, coverPage: false };
      const children = childrenOf(item);
      flat.push({
        item,
        level,
        id: String(item.id || ''),
        number: meta.number,
        front: meta.front,
        coverPage: meta.coverPage,
        children,
      });
      if (children.length) flatten(children, level + 1);
    }
  };
  flatten(outlineItems, 1);

  const referenced = new Set<string>();
  for (const id of options.referencedNodeIds || []) referenced.add(String(id).toLowerCase());
  for (const entry of flat) collectPageReferenceIds(String(entry.item.content || ''), referenced);

  const anchorStarts = new Map<number, string[]>();
  const anchorEnds = new Map<number, string[]>();
  const addAnchor = (map: Map<number, string[]>, index: number, id: string): void => {
    const list = map.get(index) || [];
    list.push(id);
    map.set(index, list);
  };
  for (let index = 0; index < flat.length; index += 1) {
    const entry = flat[index];
    if (!entry.id || !referenced.has(entry.id.toLowerCase())) continue;
    let end = index;
    while (end + 1 < flat.length && flat[end + 1].level > entry.level) end += 1;
    addAnchor(anchorStarts, index, entry.id);
    addAnchor(anchorEnds, end, entry.id);
  }
  const anchorMarkers = (ids: string[] | undefined, kind: 'S' | 'E'): string => (
    ids && ids.length ? `${ids.map((id) => `<p>YIBIAOANCHOR:${kind}:${id}</p>`).join('\n')}\n` : ''
  );

  const pushHtml = (html: string, coverPage = false) => {
    const last = ranges[ranges.length - 1];
    if (last && last.kind === 'html' && last.coverPage === coverPage) {
      last.html += `\n${html}`;
    } else {
      ranges.push({ kind: 'html', html, coverPage });
    }
  };

  for (let index = 0; index < flat.length; index += 1) {
    const entry = flat[index];
    const { item, level, id } = entry;
    if (level > 6) throw new Error('当前转换器最多支持六级章节标题');
    const title = String(item.title || '').trim() || '未命名章节';
    const numberAttr = entry.number ? ` data-yb-outline-number="${escapeHtml(entry.number)}"` : '';
    const heading = `<h${level}${numberAttr}>${escapeHtml(title)}</h${level}>`;
    const startMarkers = anchorMarkers(anchorStarts.get(index), 'S');
    const endMarkers = anchorMarkers(anchorEnds.get(index), 'E');
    if (entry.children.length) {
      pushHtml(`${startMarkers}${heading}`, entry.coverPage);
      continue;
    }
    leafCount += 1;
    if (id && businessChapterIds.has(id)) {
      ranges.push({
        kind: 'business',
        id,
        title,
        level,
        number: entry.number,
        front: entry.front,
        coverPage: entry.coverPage,
        anchorStart: anchorStarts.get(index) || [],
        anchorEnd: anchorEnds.get(index) || [],
      });
      continue;
    }
    const contentMode = String(item.contentMode ?? item.content_mode ?? 'ai-generate');
    if (contentMode === 'directory-generate') {
      if (!tocId) {
        tocId = id || entry.number;
        pushHtml(`${startMarkers}${heading}\n<p>YIBIAOTOC</p>${endMarkers ? `\n${endMarkers.trimEnd()}` : ''}`, entry.coverPage);
      } else {
        warnings.push(`目录中有多个“目录生成”小节，仅在第一个小节生成目录，其余保留待填写提示`);
        pushHtml(`${startMarkers}${heading}\n<p><em>【待填写】重复的目录生成小节</em></p>${endMarkers ? `\n${endMarkers.trimEnd()}` : ''}`, entry.coverPage);
      }
      continue;
    }
    let body = '';
    const label = entry.number ? `${entry.number} ${title}` : title;
    const content = String(item.content || '').trim();
    if (content) {
      body = await markdownToRestrictedHtml(content, warnings, label);
      const appendixSpec = options.appendixSpecs?.[id];
      if (appendixSpec && Array.isArray(appendixSpec.tables_2d) && appendixSpec.tables_2d.length) {
        body = applyAppendixSpecsToHtml(body, appendixSpec, warnings, label);
      }
    } else if (isHtmlBodyContentMode(contentMode)) {
      warnings.push(`小节 ${label} 未生成正文，仅保留标题与占位`);
      body = '<p><em>【待填写】本节正文尚未生成</em></p>';
    } else {
      body = '<p><em>【待填写】本节内容待补充</em></p>';
    }
    pushHtml(`${startMarkers}${heading}\n${body}${endMarkers ? `\n${endMarkers.trimEnd()}` : ''}`, entry.coverPage);
  }

  const sections = ranges.map((range) => {
    if (range.kind === 'business') {
      const numberAttr = range.number ? ` data-yb-outline-number="${escapeHtml(range.number)}"` : '';
      const frontAttr = range.front ? ' data-yb-front-page="true"' : '';
      const coverAttr = range.coverPage ? ' data-yb-cover-page="true"' : '';
      return `<section data-yb-business-chapter="${escapeHtml(range.id)}" data-yb-business-level="${range.level}" data-yb-business-title="${escapeHtml(range.title)}"${numberAttr} data-yb-anchor-start="${escapeHtml(range.anchorStart.join(' '))}" data-yb-anchor-end="${escapeHtml(range.anchorEnd.join(' '))}"${frontAttr}${coverAttr} data-yb-export-template="true" data-yb-export-page-template="business"></section>`;
    }
    htmlSectionCount += 1;
    const coverAttr = range.coverPage ? ' data-yb-cover-page="true"' : '';
    return `<section${coverAttr} data-yb-export-template="true" data-yb-export-page-template="true">${range.html}</section>`;
  });
  return {
    html: sections.join('\n'),
    warnings,
    tocId,
    businessChapterIds: ranges.filter((range) => range.kind === 'business').map((range) => (range as { id: string }).id),
    leafCount,
    htmlSectionCount,
  };
}

export interface OpenXmlExportOptions {
  prisma?: PrismaClient;
  projectId?: number;
  openXml?: OpenXmlHelperService;
  onProgress?: (event: { phase?: string; progress?: number; message?: string; warnings?: string[] }) => void;
  /** 直接指定商务模板（测试用）。 */
  businessTemplate?: { input: string; chapters: BidTemplateChapterMeta[] } | null;
}

export interface OpenXmlExportResult {
  buffer: Buffer;
  filename: string;
  warnings: string[];
  stats: { leafCount: number; businessChapterCount: number };
}

function buildOpenXmlExportFilename(payload: ExportWordPayload): string {
  const projectName = sanitizeFilename(payload.project_name || '标书文档');
  const rawCode = String(payload.project_code || '').trim();
  const prefix = rawCode ? `${sanitizeFilename(rawCode)}${projectName}` : projectName;
  const timestamp = formatExportTimestampMinute(new Date());
  return `${prefix}_${timestamp}.docx`;
}

export async function exportWordWithOpenXml(
  payload: ExportWordPayload & { projectId?: number },
  options: OpenXmlExportOptions = {},
): Promise<OpenXmlExportResult> {
  const service = options.openXml || getOpenXmlHelperService();
  if (!service.isAvailable()) {
    const error = new Error(`Open XML 助手尚未安装：${service.executablePath}`) as Error & { code?: string };
    error.code = 'openxml_environment';
    throw error;
  }
  const outline = Array.isArray(payload?.outline) ? payload.outline : [];
  if (!outline.length) throw new Error('大纲为空，无法导出 Word 文件。');

  const workspaceDir = payload.base_dir || payload.baseDir;
  if (!workspaceDir) throw new Error('缺少工作区目录，无法使用 Open XML 导出。');

  const onProgress = options.onProgress;
  // 整本转换要求 export_format.page 存在（C# FormatReader 的约定），缺省补空对象避免渲染直接失败。
  const exportFormat: Record<string, unknown> = { ...(payload.export_format || {}) };
  if (!exportFormat.page || typeof exportFormat.page !== 'object' || Array.isArray(exportFormat.page)) exportFormat.page = {};
  let template = options.businessTemplate || null;
  const referencedNodeIds = new Set<string>();
  let templateStateWarning: string | null = null;
  let layoutCheckWarning: string | null = null;
  if (options.projectId && options.prisma) {
    const bidTemplate = createBidTemplateService({ prisma: options.prisma, openXml: service });
    if (!template) template = await bidTemplate.resolveBidTemplateForExport(options.projectId);
    try {
      const state = await bidTemplate.readBidTemplateState(options.projectId);
      for (const table of state.ruleTables || []) {
        for (const column of table.columns || []) collectPageReferenceIds(String(column), referencedNodeIds);
        for (const row of table.rows || []) {
          if (row.group !== undefined) collectPageReferenceIds(String(row.group), referencedNodeIds);
          for (const value of row.values || []) collectPageReferenceIds(String(value), referencedNodeIds);
          for (const cell of row.cells || []) collectPageReferenceIds(String(cell.value ?? ''), referencedNodeIds);
        }
      }
      for (const raw of Object.values(state.values || {})) {
        if (typeof raw === 'string') {
          collectPageReferenceIds(raw, referencedNodeIds);
        } else if (raw && typeof raw === 'object') {
          const record = raw as Record<string, unknown>;
          for (const key of ['value', 'option', 'image']) {
            if (typeof record[key] === 'string') collectPageReferenceIds(record[key] as string, referencedNodeIds);
          }
          if (Array.isArray(record.selected)) {
            for (const item of record.selected) collectPageReferenceIds(String(item), referencedNodeIds);
          }
        }
      }
    } catch (error) {
      templateStateWarning = `读取商务模板页码引用失败：${error instanceof Error ? error.message : String(error)}`;
    }
    // 导出前版式检查：字段槽位、规则表行列、页码引用与目录锚点；问题作为告警随导出返回（不阻断出稿）。
    try {
      const report = await bidTemplate.checkBidTemplateLayout(options.projectId, {
        outline: outline as unknown as Array<Record<string, unknown>>,
        persist: true,
      });
      if (report.summary.errors || report.summary.warnings) {
        layoutCheckWarning = `商务模板版式校验发现 ${report.summary.errors} 项错误、${report.summary.warnings} 项提示：${formatTemplateLayoutIssues(report.issues, 3)}`;
      }
    } catch (error) {
      layoutCheckWarning = `商务模板版式校验未执行：${error instanceof Error ? error.message : String(error)}`;
    }
  }

  onProgress?.({ phase: 'running', progress: 15, message: '正在组装整本导出的受限 HTML。', warnings: [] });
  const businessIds = new Set((template?.chapters || []).map((chapter) => chapter.id).filter(Boolean));
  const assembled = await assembleWholeDocumentHtml(outline as unknown as Array<Record<string, unknown>>, {
    businessChapterIds: businessIds,
    referencedNodeIds,
    appendixSpecs: (payload.appendix_specs || null) as AppendixSpecs | null,
  });

  onProgress?.({ phase: 'running', progress: 45, message: '正在按模板转换整本 Word。', warnings: [] });
  const result = await service.createRestrictedHtmlDocx(workspaceDir, assembled.html, exportFormat, {
    copyAssets: true,
    assetRoot: workspaceDir,
    wholeDocument: true,
    tocMeasure: true,
    ...(template && template.chapters.length ? { businessTemplate: { input: template.input, chapters: template.chapters as unknown as Array<Record<string, unknown>> } } : {}),
  });

  const warnings = [
    ...assembled.warnings,
    ...(templateStateWarning ? [templateStateWarning] : []),
    ...(layoutCheckWarning ? [layoutCheckWarning] : []),
    ...(result.businessWarnings || []).map((item) => String(item)),
  ];
  let outputBytes = result.bytes;
  const tocEntries = (result.toc as { entries?: ExportTocEntry[] } | null)?.entries || [];
  const pageAnchors = (result.pageRefs as { anchors?: ExportPageAnchor[] } | null)?.anchors || [];
  if (tocEntries.length || pageAnchors.length) {
    onProgress?.({ phase: 'running', progress: 80, message: '正在测量并回填目录与页码引用。', warnings: [] });
    const filled = await fillExportPageNumbers({
      bytes: result.bytes,
      toc: result.toc as { entries?: ExportTocEntry[] } | null,
      pageRefs: result.pageRefs as { anchors?: ExportPageAnchor[] } | null,
      tocOnlyBytes: result.tocOnlyBytes,
      workspaceDir,
      service,
      onProgress: (message) => onProgress?.({ phase: 'running', progress: 90, message, warnings: [] }),
    });
    outputBytes = filled.bytes;
    warnings.push(...filled.warnings);
  }
  if (result.pendingMarkCount) {
    warnings.push(`共 ${result.pendingMarkCount} 处“待填写”：在 Word 中搜索“待填写”逐项补充`);
  }
  onProgress?.({ phase: 'completed', progress: 100, message: 'Word 文件已生成。', warnings });

  return {
    buffer: Buffer.from(outputBytes),
    filename: buildOpenXmlExportFilename(payload),
    warnings,
    stats: { leafCount: assembled.leafCount, businessChapterCount: assembled.businessChapterIds.length },
  };
}

/** 是否应优先走 OpenXml 整本导出：OpenXmlHelper 可用，且项目非 aligned 模式或已抽取商务模板。 */
export function shouldUseOpenXmlExport(projectId: number, outlineMode: string, available: boolean): boolean {
  if (!available) return false;
  if (outlineMode && outlineMode !== 'aligned') return true;
  return hasBidTemplateFiles(projectId);
}

/** 同步检查 OpenXmlHelper 是否可用（路由层快速判定）。 */
export function isOpenXmlExportAvailable(service: OpenXmlHelperService = getOpenXmlHelperService()): boolean {
  return service.isAvailable();
}

// 保留给测试/调试：读取工作区中已生成的商务模板章节数量。
export async function countBidTemplateChapters(projectId: number): Promise<number> {
  try {
    const { createWorkspacePaths } = await import('../document/paths');
    const metaPath = `${createWorkspacePaths(projectId).technicalPlanDir}/bid-template/meta.json`;
    if (!fsSync.existsSync(metaPath)) return 0;
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8')) as { chapters?: unknown[] };
    return Array.isArray(meta.chapters) ? meta.chapters.length : 0;
  } catch {
    return 0;
  }
}
