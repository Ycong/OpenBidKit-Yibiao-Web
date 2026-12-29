// 原方案还原统计（对齐桌面 originalRangeRestorerTool.calculateOriginalRestoration / wordCount.cjs）。
// 说明：Web 当前按“原文段”还原原方案（splitOriginalPlanSegments），因此 restored_segments 以原文段计；
// 字数使用与桌面一致的可读字数口径（剔除 Markdown 标记、图片 URL、代码块），图表仅统计显式图片引用。
import { createHash } from 'node:crypto';

export interface OriginalPlanRestorationSegment {
  id: string;
  content: string;
}

export interface OriginalPlanRestorationPlanLike {
  plan?: {
    original_material?: {
      restored?: boolean;
      optimized?: boolean;
      source_ids?: unknown;
      source_titles?: unknown;
    } | null;
  } | null;
}

export interface OriginalPlanRestorationStats {
  source_hash: string;
  total_words: number;
  restored_words: number;
  rate: number | null;
  total_images: number;
  restored_images: number;
  total_segments: number;
  restored_segments: number;
}

function stripFencedCodeBlocks(content: string) {
  return content.replace(/```[\s\S]*?```/g, '\n');
}

function stripMarkdownImages(content: string) {
  return content.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
}

function keepMarkdownLinkText(content: string) {
  return content
    .replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
}

function stripUrls(content: string) {
  return content.replace(/\b(?:https?|file|yibiao-asset):\/\/\S+/gi, ' ');
}

function stripHtml(content: string) {
  return content
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(?:p|div|section|article|tr|td|th|li|ul|ol|table|thead|tbody|blockquote|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
}

function normalizeMarkdownLine(line: string) {
  const trimmed = line.trim();
  if (!trimmed) return '';
  if (/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(trimmed)) return '';

  return line
    .replace(/^\s{0,3}#{1,6}\s+/g, ' ')
    .replace(/^\s{0,3}>\s?/g, ' ')
    .replace(/^\s*[-+*]\s+(?:\[[ xX]\]\s*)?/g, ' ')
    .replace(/^\s*\d+[.)．、]\s+/g, ' ')
    .replace(/^\s*\|/, ' ')
    .replace(/\|\s*$/g, ' ')
    .replace(/\|/g, ' ');
}

export function normalizeReadableText(content: string): string {
  return stripHtml(stripUrls(keepMarkdownLinkText(stripMarkdownImages(stripFencedCodeBlocks(String(content || ''))))))
    .split(/\r?\n/)
    .map(normalizeMarkdownLine)
    .join('\n')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[~*_#>\[\](){}|\\]/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function countReadableWords(content: string): number {
  const readableText = normalizeReadableText(content);
  if (!readableText) return 0;

  const cjkCount = (readableText.match(/[\u3400-\u9fff]/gu) || []).length;
  const withoutCjk = readableText.replace(/[\u3400-\u9fff]/gu, ' ');
  const tokenCount = (withoutCjk.match(/[A-Za-z0-9]+(?:[-_./][A-Za-z0-9]+)*/g) || []).length;
  return cjkCount + tokenCount;
}

/** 统计去重后的 Markdown / HTML 图片引用数量。 */
export function countMarkdownImages(content: string): number {
  const pattern = /!\[[^\]]*\]\(<?([^\s<>)]*)[^)]*\)|<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  const refs = new Set<string>();
  for (const match of String(content || '').matchAll(pattern)) {
    const ref = String(match[1] || match[2] || '').trim();
    if (ref && !ref.startsWith('data:')) refs.add(ref);
  }
  return refs.size;
}

export function collectOutlineLeafIds(items: Array<{ id?: unknown; children?: unknown }> | null | undefined): string[] {
  const ids: string[] = [];
  for (const item of items || []) {
    if (!item || typeof item !== 'object') continue;
    const children = Array.isArray(item.children) ? item.children : [];
    if (children.length) {
      ids.push(...collectOutlineLeafIds(children as Array<{ id?: unknown; children?: unknown }>));
      continue;
    }
    const id = String(item.id || '').trim();
    if (id) ids.push(id);
  }
  return ids;
}

export function calculateOriginalPlanRestoration(input: {
  originalMarkdown?: string;
  sourceHash?: string;
  segments?: OriginalPlanRestorationSegment[] | null;
  plans?: Record<string, OriginalPlanRestorationPlanLike | null | undefined>
    | Map<string, OriginalPlanRestorationPlanLike | null | undefined>
    | null;
  nodeIds?: string[] | Set<string> | null;
}): OriginalPlanRestorationStats {
  const originalMarkdown = String(input.originalMarkdown || '');
  const segments = Array.isArray(input.segments)
    ? input.segments.map((segment) => ({
      id: String(segment?.id || ''),
      content: String(segment?.content || ''),
    })).filter((segment) => segment.id)
    : [];
  const segmentById = new Map(segments.map((segment) => [segment.id, segment]));
  const allowedNodeIds = input.nodeIds
    ? (input.nodeIds instanceof Set ? new Set(Array.from(input.nodeIds).map((id) => String(id))) : new Set(input.nodeIds.map((id) => String(id))))
    : null;
  const entries: Array<[string, OriginalPlanRestorationPlanLike | null | undefined]> = input.plans instanceof Map
    ? Array.from(input.plans.entries())
    : Object.entries(input.plans || {});

  const restoredSegmentIds = new Set<string>();
  for (const [nodeId, planState] of entries) {
    if (allowedNodeIds && !allowedNodeIds.has(String(nodeId))) continue;
    const material = planState?.plan?.original_material;
    if (!material || material.restored !== true) continue;
    const sourceIds = Array.isArray(material.source_ids) ? material.source_ids : [];
    for (const sourceId of sourceIds) {
      const normalized = String(sourceId || '');
      if (segmentById.has(normalized)) restoredSegmentIds.add(normalized);
    }
  }

  const restoredSegments = Array.from(restoredSegmentIds)
    .map((id) => segmentById.get(id))
    .filter((segment): segment is OriginalPlanRestorationSegment => Boolean(segment));
  const restoredText = restoredSegments.map((segment) => segment.content).join('\n');
  const totalWords = countReadableWords(originalMarkdown);
  const restoredWords = countReadableWords(restoredText);

  return {
    source_hash: String(input.sourceHash || createHash('sha256').update(originalMarkdown, 'utf8').digest('hex')),
    total_words: totalWords,
    restored_words: restoredWords,
    rate: totalWords > 0 ? (restoredWords / totalWords) * 100 : null,
    total_images: countMarkdownImages(originalMarkdown),
    restored_images: countMarkdownImages(restoredText),
    total_segments: segments.length,
    restored_segments: restoredSegments.length,
  };
}
