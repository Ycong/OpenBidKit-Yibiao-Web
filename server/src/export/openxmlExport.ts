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
import { sanitizeFilename, formatExportTimestampMinute, type ExportWordPayload } from './format';
import { getOpenXmlHelperService, type OpenXmlHelperService } from '../openxml/service';
import { fillExportPageNumbers, type ExportPageAnchor, type ExportTocEntry } from './pageNumbers';
import { isHtmlBodyContentMode } from '../technical-plan/outlineModes';
import {
  createBidTemplateService,
  hasBidTemplateFiles,
  type BidTemplateChapterMeta,
} from '../technical-plan/bidTemplate';
import type { PrismaClient } from '@prisma/client';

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
}

/**
 * 按大纲顺序组装整本导出的受限 HTML（纯组装，不调用 C#）。
 *  - 有 children 的节点只输出标题并递归；
 *  - 叶子若是商务模板章节 → 输出空的 business section 占位；
 *  - directory-generate 叶子 → 输出 <p>YIBIAOTOC</p>（仅第一个）；
 *  - 技术正文叶子（ai-generate / engineering-appendix）→ 标题 + Markdown 转 HTML；
 *  - 其余非商务叶子（未抽取模板时）→ 标题 + 待填写占位。
 */
export async function assembleWholeDocumentHtml(
  outline: Array<Record<string, unknown>>,
  options: AssembleOptions = {},
): Promise<AssembledWholeDocument> {
  const businessChapterIds = options.businessChapterIds || new Set<string>();
  const warnings: string[] = [];
  type HtmlRange = { kind: 'html'; html: string; coverPage: boolean };
  type BusinessRange = { kind: 'business'; id: string; title: string; level: number; number: string; front: boolean; coverPage: boolean };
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

  const pushHtml = (html: string, coverPage = false) => {
    const last = ranges[ranges.length - 1];
    if (last && last.kind === 'html' && last.coverPage === coverPage) {
      last.html += `\n${html}`;
    } else {
      ranges.push({ kind: 'html', html, coverPage });
    }
  };

  const walk = async (items: Array<Record<string, unknown>>, level: number): Promise<void> => {
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index] || {};
      if (level > 6) throw new Error('当前转换器最多支持六级章节标题');
      const meta = nodeMeta.get(item) || { number: '', front: false, coverPage: false };
      const title = String(item.title || '').trim() || '未命名章节';
      const numberAttr = meta.number ? ` data-yb-outline-number="${escapeHtml(meta.number)}"` : '';
      const heading = `<h${level}${numberAttr}>${escapeHtml(title)}</h${level}>`;
      const children = childrenOf(item);
      const id = String(item.id || '');
      if (children.length) {
        pushHtml(heading, meta.coverPage);
        await walk(children, level + 1);
        continue;
      }
      leafCount += 1;
      if (id && businessChapterIds.has(id)) {
        ranges.push({ kind: 'business', id, title, level, number: meta.number, front: meta.front, coverPage: meta.coverPage });
        continue;
      }
      const contentMode = String(item.contentMode ?? item.content_mode ?? 'ai-generate');
      if (contentMode === 'directory-generate') {
        if (!tocId) {
          tocId = id || meta.number;
          pushHtml(`${heading}\n<p>YIBIAOTOC</p>`, meta.coverPage);
        } else {
          warnings.push(`目录中有多个“目录生成”小节，仅在第一个小节生成目录，其余保留待填写提示`);
          pushHtml(`${heading}\n<p><em>【待填写】重复的目录生成小节</em></p>`, meta.coverPage);
        }
        continue;
      }
      let body = '';
      const label = meta.number ? `${meta.number} ${title}` : title;
      const content = String(item.content || '').trim();
      if (content) {
        body = await markdownToRestrictedHtml(content, warnings, label);
      } else if (isHtmlBodyContentMode(contentMode)) {
        warnings.push(`小节 ${label} 未生成正文，仅保留标题与占位`);
        body = '<p><em>【待填写】本节正文尚未生成</em></p>';
      } else {
        body = '<p><em>【待填写】本节内容待补充</em></p>';
      }
      pushHtml(`${heading}\n${body}`, meta.coverPage);
    }
  };

  await walk(outlineItems, 1);

  const sections = ranges.map((range) => {
    if (range.kind === 'business') {
      const numberAttr = range.number ? ` data-yb-outline-number="${escapeHtml(range.number)}"` : '';
      const frontAttr = range.front ? ' data-yb-front-page="true"' : '';
      const coverAttr = range.coverPage ? ' data-yb-cover-page="true"' : '';
      return `<section data-yb-business-chapter="${escapeHtml(range.id)}" data-yb-business-level="${range.level}" data-yb-business-title="${escapeHtml(range.title)}"${numberAttr} data-yb-anchor-start="" data-yb-anchor-end=""${frontAttr}${coverAttr} data-yb-export-template="true" data-yb-export-page-template="business"></section>`;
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
  let template = options.businessTemplate || null;
  if (!template && options.projectId && options.prisma) {
    const bidTemplate = createBidTemplateService({ prisma: options.prisma, openXml: service });
    template = await bidTemplate.resolveBidTemplateForExport(options.projectId);
  }

  onProgress?.({ phase: 'running', progress: 15, message: '正在组装整本导出的受限 HTML。', warnings: [] });
  const businessIds = new Set((template?.chapters || []).map((chapter) => chapter.id).filter(Boolean));
  const assembled = await assembleWholeDocumentHtml(outline as unknown as Array<Record<string, unknown>>, { businessChapterIds: businessIds });

  onProgress?.({ phase: 'running', progress: 45, message: '正在按模板转换整本 Word。', warnings: [] });
  const result = await service.createRestrictedHtmlDocx(workspaceDir, assembled.html, payload.export_format || {}, {
    copyAssets: true,
    assetRoot: workspaceDir,
    wholeDocument: true,
    tocMeasure: true,
    ...(template && template.chapters.length ? { businessTemplate: { input: template.input, chapters: template.chapters as unknown as Array<Record<string, unknown>> } } : {}),
  });

  const warnings = [...assembled.warnings, ...(result.businessWarnings || []).map((item) => String(item))];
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
