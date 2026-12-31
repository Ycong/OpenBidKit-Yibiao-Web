// Word 页栏留白检测（移植自桌面 contentGenerationLayout.cjs 的 flowSlots/analyzeLayout 思路）：
// 通过 @docx-editor.dev/core 的完整版式 JSON 找出页尾/分栏尾的大片空白，估算可补写字数并给出上下文。
// 试导出可为图片段落写入不可见书签；检测器据此把图片前的留白映射回小节与图片，
// 供 v2 正文在图片前自动补写过渡段并复查。
import { createWordLayoutMeasurer, type WordLayoutMeasurer } from '../openxml/wordLayout';

export interface LayoutBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutLine {
  box?: LayoutBox;
  spans?: Array<{ text?: string }>;
  drawings?: unknown[];
}

export interface LayoutParagraph {
  kind?: string;
  paragraphId?: string;
  box?: LayoutBox;
  lines?: LayoutLine[];
  fragmentIndex?: number;
  outlineLevel?: number | null;
  styleId?: string;
  props?: Array<{ localName?: string }>;
  spacing?: { before?: number; after?: number };
  rows?: Array<{ cells?: Array<{ blocks?: LayoutParagraph[] }> }>;
}

export interface LayoutPage {
  index?: number;
  contentBox?: LayoutBox;
  fragments?: LayoutParagraph[];
}

export interface WordLayoutJson {
  pages?: LayoutPage[];
  destinations?: Array<{
    anchor?: { name?: string; paragraphId?: string };
  }>;
}

export interface LayoutSource {
  name: string;
  section_id: string;
  image: boolean;
  image_src?: string;
  image_alt?: string;
  image_ordinal?: number;
}

export interface LayoutGap {
  page: number;
  column: number;
  gap_cm: number;
  suggested_words: number;
  preceding_text: string;
  next_text: string;
  paragraph_id?: string;
  section_id?: string;
  image_src?: string;
  image_alt?: string;
  image_ordinal?: number;
}

export interface AnalyzeLayoutGapsOptions {
  thresholdCm?: number;
  minLines?: number;
  twoColumn?: boolean;
  layoutSources?: LayoutSource[];
}

export interface MeasureLayoutGapsOptions extends AnalyzeLayoutGapsOptions {
  signal?: AbortSignal;
  createMeasurer?: () => Promise<WordLayoutMeasurer>;
}

interface FlowSlot {
  page: number;
  column: number;
  blocks: LayoutParagraph[];
  limit: number;
}

function boxOf(block: LayoutParagraph): LayoutBox | null {
  const box = block.box;
  if (!box || !Number.isFinite(box.y) || !Number.isFinite(box.height)) return null;
  return box;
}

/** 布局中的表格段落坐标已相对正文区，递归只取段落内容，不把表格单元格空白当页尾。 */
function paragraphs(blocks: LayoutParagraph[] | undefined): LayoutParagraph[] {
  return (blocks || []).flatMap((block) => {
    if (block.kind === 'paragraph' || block.lines?.length) return [block];
    return (block.rows || []).flatMap((row) => (row.cells || []).flatMap((cell) => paragraphs(cell.blocks)));
  });
}

function lineText(line: LayoutLine): string {
  return (line.spans || []).map((span) => String(span?.text || '')).join('');
}

function readableWordCount(text: string): number {
  // 与桌面 wordCount.cjs / layoutSupplement 口径一致：汉字逐字计，连续英文/数字按词计，标点与空白不计。
  const readable = String(text || '').trim();
  if (!readable) return 0;
  const cjkCount = (readable.match(/[\u3400-\u9fff]/gu) || []).length;
  const withoutCjk = readable.replace(/[\u3400-\u9fff]/gu, ' ');
  const tokenCount = (withoutCjk.match(/[A-Za-z0-9]+(?:[-_./][A-Za-z0-9]+)*/g) || []).length;
  return cjkCount + tokenCount;
}

function lineHasContent(line: LayoutLine): boolean {
  return Boolean(line.drawings?.length) || (line.spans || []).some((span) => String(span?.text || '').trim());
}

function isHeadingParagraph(paragraph: LayoutParagraph): boolean {
  if (paragraph.outlineLevel != null) return true;
  return /heading|标题/i.test(String(paragraph.styleId || ''));
}

/** 按实际文流分组：单栏；或通栏元素之间的左栏、右栏（通栏边界前的平衡留白不检测）。 */
function flowSlots(layout: WordLayoutJson, twoColumn: boolean): FlowSlot[] {
  const slots: FlowSlot[] = [];
  for (const page of layout.pages || []) {
    const contentBox = page.contentBox;
    const fragments = page.fragments || [];
    if (!contentBox || !fragments.length) continue;
    const pageNumber = Number(page.index ?? 0) + 1;
    const width = Number(contentBox.width) || Math.max(0, ...fragments.map((block) => boxOf(block)?.width || 0));
    const limit = Number(contentBox.height) || Math.max(...fragments.map((block) => {
      const box = boxOf(block);
      return box ? box.y + box.height : 0;
    }));
    const dual = twoColumn && width > 0
      && fragments.some((block) => {
        const box = boxOf(block);
        return box && box.width > width * 0.35 && box.width < width * 0.6;
      });
    if (!dual) {
      slots.push({ page: pageNumber, column: 1, blocks: fragments, limit });
      continue;
    }
    let band: LayoutParagraph[] = [];
    const flush = (bandLimit: number) => {
      for (const column of [1, 2]) {
        const blocks = band.filter((block) => {
          const box = boxOf(block);
          return box ? (box.x < width / 2 ? 1 : 2) === column : column === 1;
        });
        if (blocks.length) slots.push({ page: pageNumber, column, blocks, limit: bandLimit });
      }
      band = [];
    };
    for (const block of fragments) {
      const box = boxOf(block);
      if (!box) continue;
      if (box.width > width * 0.8) {
        flush(box.y);
        slots.push({ page: pageNumber, column: 0, blocks: [block], limit: box.y + box.height });
      } else {
        band.push(block);
      }
    }
    flush(limit);
  }
  return slots;
}

/** 在当前栏末尾找可补写的留白，并用邻近完整正文行估算可补字数。 */
export function analyzeLayoutGaps(layout: WordLayoutJson, options: AnalyzeLayoutGapsOptions = {}): LayoutGap[] {
  const thresholdCm = Number.isFinite(Number(options.thresholdCm)) ? Number(options.thresholdCm) : 3;
  const minLines = Number.isFinite(Number(options.minLines)) ? Number(options.minLines) : 4;
  const slots = flowSlots(layout, options.twoColumn === true);
  const sourceByName = new Map((options.layoutSources || []).map((source) => [source.name, source]));
  const sourceByParagraph = new Map<string, LayoutSource>();
  for (const destination of layout.destinations || []) {
    const name = String(destination?.anchor?.name || '');
    const paragraphId = String(destination?.anchor?.paragraphId || '');
    const source = sourceByName.get(name);
    if (source && paragraphId) sourceByParagraph.set(paragraphId, source);
  }
  const gaps: LayoutGap[] = [];
  for (let index = 0; index < slots.length - 1; index += 1) {
    const slot = slots[index];
    const next = slots[index + 1];
    const slotBoxes = slot.blocks.map(boxOf).filter((box): box is LayoutBox => Boolean(box));
    if (!slotBoxes.length) continue;
    const following = paragraphs(next.blocks).find((paragraph) => (paragraph.lines || []).some(lineHasContent));
    if (!following) continue;
    // 跨页/跨栏续片、显式分页、下一章标题都不是补写位置。
    if (following.fragmentIndex && following.fragmentIndex > 0) continue;
    if (isHeadingParagraph(following)) continue;
    if ((following.props || []).some((prop) => prop?.localName === 'pageBreakBefore')) continue;
    if (slot.page === next.page && next.column === 0) continue;

    const followingSource = following.paragraphId ? sourceByParagraph.get(following.paragraphId) : undefined;
    const imageSource = followingSource?.image ? followingSource : undefined;
    const bottom = Math.max(0, ...slotBoxes.map((box) => box.y + box.height));
    const gap = slot.limit - bottom;
    if (gap < 72 / 2.54 * thresholdCm) continue;

    if (imageSource) {
      const nextParagraphs = paragraphs(next.blocks);
      // 桌面规则：取本页/栏首图片段落起、到下一张图片书签前的整块高度，能放下时不计入图片挤出留白。
      const nextSourceIndex = nextParagraphs.findIndex((paragraph, index) => index > 0
        && paragraph.paragraphId
        && sourceByParagraph.has(paragraph.paragraphId)
        && sourceByParagraph.get(paragraph.paragraphId) !== imageSource);
      const imageBlock = nextParagraphs.slice(0, nextSourceIndex < 0 ? undefined : nextSourceIndex);
      const imageBoxes = imageBlock.map(boxOf).filter((box): box is LayoutBox => Boolean(box));
      if (!imageBoxes.length) continue;
      const blockTop = Math.min(...imageBoxes.map((box) => box.y));
      const blockBottom = Math.max(...imageBoxes.map((box) => box.y + box.height));
      // 能放下的图片块不归因于图片挤出留白，避免把分栏平衡误判为缺字。
      if (blockBottom - blockTop <= gap) continue;
    }

    const currentParagraphs = paragraphs(slot.blocks);
    const previousWithLines = currentParagraphs.filter((paragraph) => (paragraph.lines || []).length > 0);
    const columnWidth = Math.max(...slotBoxes.map((box) => box.width));
    const body = previousWithLines.filter((paragraph) => {
      const box = boxOf(paragraph);
      return paragraph.outlineLevel == null
        && (!paragraph.styleId || /^normal$/i.test(paragraph.styleId))
        && box
        && Math.abs(box.width - columnWidth) < columnWidth * 0.08
        && !(paragraph.lines || []).some((line) => line.drawings?.length);
    });
    // 只用邻近的完整正文行估算；短段尾行、图注和表格窄列不能代表正文密度。
    const lines = body.slice(-8)
      .flatMap((paragraph) => (paragraph.lines || []).slice(0, -1))
      .filter((line) => readableWordCount(lineText(line)) > 0);
    if (!lines.length) continue;
    const lineHeight = lines.reduce((sum, line) => sum + (line.box?.height || 0), 0) / lines.length;
    if (!Number.isFinite(lineHeight) || lineHeight <= 0) continue;
    if (gap <= lineHeight * minLines) continue;
    const wordsPerLine = lines.reduce((sum, line) => sum + readableWordCount(lineText(line)), 0) / lines.length;
    if (wordsPerLine <= 0) continue;
    const spacing = body.at(-1)?.spacing || {};
    const usable = gap - lineHeight - (Number(spacing.before) || 0) - (Number(spacing.after) || 0);
    const suggestedWords = Math.floor(Math.floor(usable / lineHeight) * wordsPerLine);
    if (suggestedWords <= 0) continue;
    const previousParagraph = currentParagraphs.at(-1);
    const previousText = (previousParagraph?.lines || []).map(lineText).join('').slice(-160);
    const nextText = (following.lines || []).map(lineText).join('').trim().slice(0, 160);
    gaps.push({
      page: slot.page,
      column: slot.column,
      gap_cm: Number((gap * 2.54 / 72).toFixed(2)),
      suggested_words: suggestedWords,
      preceding_text: previousText,
      next_text: nextText,
      ...(following.paragraphId ? { paragraph_id: following.paragraphId } : {}),
      ...(imageSource ? {
        section_id: imageSource.section_id,
        ...(imageSource.image_src ? { image_src: imageSource.image_src } : {}),
        ...(imageSource.image_alt ? { image_alt: imageSource.image_alt } : {}),
        ...(imageSource.image_ordinal != null ? { image_ordinal: imageSource.image_ordinal } : {}),
      } : {}),
    });
  }
  return gaps;
}

/** 对整本 docx 做真实 Word 布局测量并检测页栏留白；调用方负责处理环境缺失等异常。 */
export async function measureDocxLayoutGaps(bytes: Buffer, options: MeasureLayoutGapsOptions = {}): Promise<LayoutGap[]> {
  if (options.signal?.aborted) {
    const error = new Error('留白检测已取消');
    error.name = 'AbortError';
    throw error;
  }
  const measurer = await (options.createMeasurer || (() => createWordLayoutMeasurer()))();
  try {
    if (typeof measurer.readLayout !== 'function') throw new Error('当前 Word 布局测量器不支持留白检测');
    const layout = await measurer.readLayout(bytes, { signal: options.signal });
    return analyzeLayoutGaps(layout as WordLayoutJson, options);
  } finally {
    await measurer.close().catch(() => undefined);
  }
}
