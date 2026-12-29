// OpenXmlHelper 整本导出链路（Web 版）。
//
// 与现有 docxBuilder（docx 库 TS 实现）并存：
//  - docxBuilder 负责技术方案（aligned 模式）导出，保留原有行为；
//  - 本模块在 OpenXmlHelper 可用且项目为完整投标文件/商务标独立成册（或已抽取商务模板）时启用，
//    把大纲 + 正文 Markdown 组装成受限 HTML，交给 C# render-restricted-html-docx(whole_document)：
//      · 商务模板章节以 <section data-yb-business-chapter> 占位，由 C# 按模版原样并入；
//      · 技术方案叶子由 Markdown 渲染为受限 HTML（图片转 data-yb-asset-ref）；
//      · 目录生成叶子输出 <p>YIBIAOTOC</p>，由 C# 生成 Word 目录域。
//  - Web 端没有桌面 Electron 隐藏窗口测页码，目录页码留空并在 warnings 提示在 Word 中更新域。
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import * as cheerio from 'cheerio';
import { renderMarkdownHtml } from './markdown';
import { sanitizeFilename, formatExportTimestampMinute, type ExportWordPayload } from './format';
import { getOpenXmlHelperService, type OpenXmlHelperService } from '../openxml/service';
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
  const ranges: Array<{ kind: 'html'; html: string } | { kind: 'business'; id: string; title: string; level: number; number: string }> = [];
  let tocId: string | null = null;
  let leafCount = 0;
  let htmlSectionCount = 0;

  const pushHtml = (html: string) => {
    const last = ranges[ranges.length - 1];
    if (last && last.kind === 'html') {
      last.html += `\n${html}`;
    } else {
      ranges.push({ kind: 'html', html });
    }
  };

  const walk = async (items: Array<Record<string, unknown>>, level: number, parentNumber: string): Promise<void> => {
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index] || {};
      if (level > 6) throw new Error('当前转换器最多支持六级章节标题');
      const number = parentNumber ? `${parentNumber}.${index + 1}` : `${index + 1}`;
      const title = String(item.title || '').trim() || '未命名章节';
      const heading = `<h${level} data-yb-outline-number="${number}">${escapeHtml(title)}</h${level}>`;
      const children = Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : [];
      const id = String(item.id || '');
      if (children.length) {
        pushHtml(heading);
        await walk(children, level + 1, number);
        continue;
      }
      leafCount += 1;
      if (id && businessChapterIds.has(id)) {
        ranges.push({ kind: 'business', id, title, level, number });
        continue;
      }
      const contentMode = String(item.contentMode ?? item.content_mode ?? 'ai-generate');
      if (contentMode === 'directory-generate') {
        if (!tocId) {
          tocId = id || number;
          pushHtml(`${heading}\n<p>YIBIAOTOC</p>`);
        } else {
          warnings.push(`目录中有多个“目录生成”小节，仅在第一个小节生成目录，其余保留待填写提示`);
          pushHtml(`${heading}\n<p><em>【待填写】重复的目录生成小节</em></p>`);
        }
        continue;
      }
      let body = '';
      if (isHtmlBodyContentMode(contentMode)) {
        const content = String(item.content || '').trim();
        if (content) {
          body = await markdownToRestrictedHtml(content, warnings, `${number} ${title}`);
        } else {
          warnings.push(`小节 ${number} ${title} 未生成正文，仅保留标题与占位`);
          body = '<p><em>【待填写】本节正文尚未生成</em></p>';
        }
      } else {
        body = '<p><em>【待填写】本节内容待补充</em></p>';
      }
      pushHtml(`${heading}\n${body}`);
    }
  };

  await walk(Array.isArray(outline) ? outline : [], 1, '');

  const sections = ranges.map((range) => {
    if (range.kind === 'business') {
      return `<section data-yb-business-chapter="${escapeHtml(range.id)}" data-yb-business-level="${range.level}" data-yb-business-title="${escapeHtml(range.title)}" data-yb-outline-number="${escapeHtml(range.number)}" data-yb-anchor-start="" data-yb-anchor-end="" data-yb-export-template="true" data-yb-export-page-template="business"></section>`;
    }
    htmlSectionCount += 1;
    return `<section data-yb-export-template="true" data-yb-export-page-template="true">${range.html}</section>`;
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
    ...(template && template.chapters.length ? { businessTemplate: { input: template.input, chapters: template.chapters as unknown as Array<Record<string, unknown>> } } : {}),
  });

  const warnings = [...assembled.warnings, ...(result.businessWarnings || []).map((item) => String(item))];
  if (result.toc && Array.isArray((result.toc as { entries?: unknown[] }).entries) && (result.toc as { entries: unknown[] }).entries.length) {
    warnings.push('目录页码未自动测量：请在 Word 中右键目录 → 更新域，刷新页码');
  }
  if (result.pendingMarkCount) {
    warnings.push(`共 ${result.pendingMarkCount} 处“待填写”：在 Word 中搜索“待填写”逐项补充`);
  }
  onProgress?.({ phase: 'completed', progress: 100, message: 'Word 文件已生成。', warnings });

  return {
    buffer: Buffer.from(result.bytes),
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
