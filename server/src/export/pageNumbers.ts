// 整本导出目录与页码引用回填（Web 版，对齐桌面 technicalPlanToc.cjs 的核心流程）。
// 1. 用 Chromium + @docx-editor.dev/core 测量整本 docx：目录书签（_Toc…）与页码锚点（_YbP…）所在页；
// 2. 目录回填后条目可能变窄导致目录少页：用只含目录的小文档复测，按页差调整目录之后的条目与锚点，最多 3 轮；
// 3. 调 OpenXmlHelper fill-toc-page-numbers 把页码写入目录与页码引用域的缓存值。
// 测量失败不阻断导出：页码留空并提示在 Word 中更新域。
import type { OpenXmlHelperService } from '../openxml/service';
import { createWordLayoutMeasurer, type WordLayoutMeasurer } from '../openxml/wordLayout';

export interface ExportTocEntry {
  bookmark?: string;
  level?: number;
  text?: string;
  afterToc?: boolean;
}

export interface ExportPageAnchor {
  bookmark?: string;
  afterToc?: boolean;
}

export interface FillExportPageNumbersArgs {
  bytes: Buffer;
  toc: { entries?: ExportTocEntry[] } | null;
  pageRefs: { anchors?: ExportPageAnchor[] } | null;
  tocOnlyBytes: Buffer | null;
  workspaceDir: string;
  service: OpenXmlHelperService;
  onProgress?: (message: string) => void;
  /** 测试注入：默认用 Chromium 布局测量。 */
  createMeasurer?: () => Promise<WordLayoutMeasurer>;
}

export interface FillExportPageNumbersResult {
  bytes: Buffer;
  warnings: string[];
  measured: boolean;
}

const MAX_TOC_ROUNDS = 3;
const UPDATE_HINT = '请在 Word 中右键目录 → 更新域';
const REF_HINT = '请在 Word 中全选（Ctrl+A）后按 F9 更新域';

export async function fillExportPageNumbers(args: FillExportPageNumbersArgs): Promise<FillExportPageNumbersResult> {
  const entries = (args.toc?.entries || []).filter((entry): entry is ExportTocEntry & { bookmark: string } => Boolean(entry?.bookmark));
  const anchors = (args.pageRefs?.anchors || []).filter((anchor): anchor is ExportPageAnchor & { bookmark: string } => Boolean(anchor?.bookmark));
  const warnings: string[] = [];
  if (!entries.length && !anchors.length) {
    return { bytes: args.bytes, warnings, measured: false };
  }

  let pageNumbers: Record<string, string> = {};
  let anchorPages: Record<string, string> = {};
  let measured = false;
  let measurer: WordLayoutMeasurer | null = null;
  try {
    args.onProgress?.('正在测量 Word 页码');
    measurer = await (args.createMeasurer || createWordLayoutMeasurer)();
    const full = await measurer.readWordPageAnchors(args.bytes, '_');
    const pageIndexes = new Map(full.destinations);
    const pageOf = (bookmark: string): number | null => {
      const index = pageIndexes.get(bookmark);
      return index === undefined ? null : Number(full.pages[index] ?? index + 1);
    };
    const pagesOf = (items: Array<{ bookmark: string; afterToc?: boolean }>, delta: number): Record<string, string> =>
      Object.fromEntries(items.flatMap((item) => {
        const page = pageOf(item.bookmark);
        return page === null ? [] : [[item.bookmark, String(item.afterToc ? page - delta : page)]];
      }));

    let delta = 0;
    if (entries.length) {
      if (!args.tocOnlyBytes) throw new Error('缺少只含目录的小文档，无法复测目录页数');
      const tocPages = (await measurer.readWordPageAnchors(args.tocOnlyBytes, '_Toc')).pageCount;
      for (let round = 1; ; round += 1) {
        pageNumbers = pagesOf(entries, delta);
        const small = await args.service.fillTocPageNumbers(args.workspaceDir, args.tocOnlyBytes, pageNumbers, null);
        const measuredToc = (await measurer.readWordPageAnchors(small.bytes, '_Toc')).pageCount;
        const nextDelta = tocPages - measuredToc;
        if (nextDelta === delta) break;
        if (round >= MAX_TOC_ROUNDS) break;
        delta = nextDelta;
      }
    }
    anchorPages = pagesOf(anchors, delta);
    measured = true;
  } catch (error) {
    warnings.push(entries.length ? `目录页码未能自动测量，已留空：${UPDATE_HINT}` : '');
    warnings.push(anchors.length ? `页码引用未能自动测量，已留空：${REF_HINT}` : '');
    if (!entries.length && !anchors.length) {
      warnings.push(`页码测量失败：${error instanceof Error ? error.message : String(error)}`);
    }
  } finally {
    if (measurer) await measurer.close().catch(() => undefined);
  }

  args.onProgress?.('正在回填目录与页码引用');
  try {
    const filled = await args.service.fillTocPageNumbers(
      args.workspaceDir,
      args.bytes,
      entries.length ? pageNumbers : null,
      anchors.length ? anchorPages : null,
    );
    if (measured) {
      if (Object.keys(pageNumbers).length) warnings.push(`目录页码已按浏览器 Word 布局测量回填，与 Word 分页可能略有出入：如需精确，${UPDATE_HINT}`);
      if (Object.keys(anchorPages).length) warnings.push(`页码引用已按浏览器 Word 布局测量回填，与 Word 分页可能略有出入：如需精确，${REF_HINT}`);
    }
    if (filled.missingCount) warnings.push(`${filled.missingCount} 条目录页码未能计算，已留空：${UPDATE_HINT}`);
    if (filled.refMissingCount) warnings.push(`${filled.refMissingCount} 处页码引用未能计算，已留空：${REF_HINT}`);
    return { bytes: filled.bytes, warnings, measured };
  } catch (error) {
    warnings.push(`目录/页码引用回填失败：${error instanceof Error ? error.message : String(error)}`);
    return { bytes: args.bytes, warnings, measured: false };
  }
}
