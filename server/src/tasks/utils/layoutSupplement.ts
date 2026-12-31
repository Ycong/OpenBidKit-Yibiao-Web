// 页栏留白自动补写（移植自桌面 contentGenerationLayoutTools.cjs 的补写规则与字数校验）。
// Web 正文为 Markdown：按试导出图片书签对应的图片地址/序号定位图片块，在图片前插入过渡段，
// 随后由 v2 runner 重新导出并复查留白。
import type { ChatMessage } from './contentGenerationHelpers';

export const LAYOUT_SUPPLEMENT_MIN_RATIO = 0.7;

/** 与桌面 wordCount.cjs 一致：汉字逐字计，连续英文/数字按词计，标点与空白不计。 */
export function countLayoutSupplementWords(input: string): number {
  const readable = String(input || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[~*_#>\[\](){}|\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!readable) return 0;
  const cjkCount = (readable.match(/[\u3400-\u9fff]/gu) || []).length;
  const withoutCjk = readable.replace(/[\u3400-\u9fff]/gu, ' ');
  const tokenCount = (withoutCjk.match(/[A-Za-z0-9]+(?:[-_./][A-Za-z0-9]+)*/g) || []).length;
  return cjkCount + tokenCount;
}

export interface MarkdownFigureLocation {
  /** 图片所在行起始偏移，补写段落插在这里。 */
  start: number;
  imageStart: number;
  imageEnd: number;
  src: string;
  alt: string;
  caption: string;
  precedingText: string;
  imageOrdinal: number;
}

interface MarkdownFigureCandidate extends MarkdownFigureLocation {
  lineIndex: number;
}

function splitLinesWithOffsets(content: string): Array<{ text: string; start: number; end: number }> {
  const lines: Array<{ text: string; start: number; end: number }> = [];
  let start = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== '\n') continue;
    const end = index > start && content[index - 1] === '\r' ? index - 1 : index;
    lines.push({ text: content.slice(start, end), start, end: index + 1 });
    start = index + 1;
  }
  if (start <= content.length) {
    const end = content.length > start && content[content.length - 1] === '\r' ? content.length - 1 : content.length;
    lines.push({ text: content.slice(start, end), start, end: content.length });
  }
  return lines;
}

function sourceFileName(value: string): string {
  const withoutQuery = String(value || '').split(/[?#]/)[0];
  return withoutQuery.split(/[\\/]/).pop() || withoutQuery;
}

/** 在 Markdown 正文中定位图片块（跳过代码围栏）；优先按图片地址匹配，缺失时按本节图片序号兜底。 */
export function locateMarkdownFigure(
  content: string,
  target: { image_src?: string; image_ordinal?: number },
): MarkdownFigureLocation | null {
  const lines = splitLinesWithOffsets(String(content || ''));
  const candidates: MarkdownFigureCandidate[] = [];
  let inFence = false;
  let ordinal = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const { text, start } = lines[index];
    if (/^\s*(```|~~~)/.test(text)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const matched = text.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)\s*$/);
    if (!matched) continue;
    ordinal += 1;
    let nextIndex = index + 1;
    while (nextIndex < lines.length && !lines[nextIndex].text.trim()) nextIndex += 1;
    const captionMatch = nextIndex < lines.length ? lines[nextIndex].text.trim().match(/^图\s*[:：]\s*(.+)$/) : null;
    const prefix = String(content || '').slice(0, start);
    const precedingText = prefix
      .split(/\r?\n\s*\r?\n/)
      .map((block) => block.trim())
      .filter(Boolean)
      .slice(-2)
      .join('\n')
      .slice(-1000);
    candidates.push({
      start,
      imageStart: start,
      imageEnd: lines[index].end,
      src: matched[2].trim(),
      alt: matched[1].trim(),
      caption: captionMatch ? captionMatch[1].trim() : '',
      precedingText,
      imageOrdinal: ordinal,
      lineIndex: index,
    });
  }

  const source = String(target.image_src || '').trim();
  let found = source ? candidates.find((candidate) => candidate.src === source) : undefined;
  if (!found && source && target.image_ordinal != null) {
    const byOrdinal = candidates.find((candidate) => candidate.imageOrdinal === Number(target.image_ordinal));
    if (byOrdinal && sourceFileName(byOrdinal.src) === sourceFileName(source)) found = byOrdinal;
  }
  if (!found && !source && target.image_ordinal != null) {
    found = candidates.find((candidate) => candidate.imageOrdinal === Number(target.image_ordinal));
  }
  if (!found) return null;
  const { lineIndex: _lineIndex, ...location } = found;
  return location;
}

/** 在图片块前插入一段纯文本过渡段，保留正文其余内容与排版。 */
export function insertMarkdownSupplement(content: string, location: MarkdownFigureLocation, text: string): string {
  const lead = String(text || '').trim();
  if (!lead) return content;
  return `${content.slice(0, location.start)}${lead}\n\n${content.slice(location.start)}`;
}

/** 归一化模型输出：只允许纯文本或单个 text/txt 代码围栏，去掉段内换行，拒绝 HTML/多代码块。 */
export function normalizeLayoutSupplementText(reply: string): string {
  let text = String(reply || '').trim();
  const fenceLines = text.match(/^[ \t]*`{3,}[^\r\n]*$/gm) || [];
  if (fenceLines.length) {
    if (fenceLines.length !== 2) {
      throw new Error('补写结果必须为纯文本或单个完整代码块，不能包含多个代码块或未闭合围栏');
    }
    const wrapped = text.match(/^[ \t]*```([^\r\n`]*)\r?\n([\s\S]*?)(?:\r?\n)?^[ \t]*```[ \t]*\r?$/m);
    if (!wrapped) throw new Error('补写结果必须为纯文本或单个完整代码块');
    const language = wrapped[1].trim().toLowerCase();
    if (language && !['text', 'txt', 'plaintext'].includes(language)) {
      throw new Error('补写代码块只能声明 text 或 txt');
    }
    text = wrapped[2];
  }
  const normalized = text.replace(/\s*\r?\n\s*/g, '').trim();
  if (!normalized) throw new Error('没有输出文字');
  if (/[<>]/.test(normalized)) throw new Error('只输出一段纯文本，不使用 HTML 标签');
  return normalized;
}

export interface LayoutSupplementPromptInput {
  sectionTitle: string;
  chapterPath?: string;
  writingFocus?: string;
  precedingText?: string;
  caption?: string;
  minWords: number;
  maxWords: number;
  globalFactsText: string;
  globalFactsRequirement?: string;
}

export const LAYOUT_SUPPLEMENT_SYSTEM = `你负责为投标正文补写一段过渡文字，插在指定图片之前，用于填补排版留白。
要求：写一段连贯的纯文本，承接前文并自然引出后面的图片；内容与本节标题和写作重点直接相关，有实际信息，不用重复套话填空；不新增无依据的事实、数值或承诺，全局事实未明确的信息按本项目事实缺失处理要求执行；不用标题、列表、Markdown、HTML 或 LaTeX。
字数口径：每个汉字计 1 字，连续的英文字母或数字计 1 字，标点和空白不计。字数必须在要求范围内，宁少勿多。
只输出这一段文字。`;

/** 构造补写提示词：系统规则、完整全局事实、本节与图片前文/图注分开传入。 */
export function buildLayoutSupplementMessages(input: LayoutSupplementPromptInput): ChatMessage[] {
  const sharedInput = `全局事实设定（完整内容）：\n${input.globalFactsText || '未设定全局事实。'}\n\n本项目事实缺失处理要求：\n${input.globalFactsRequirement || buildLayoutFactsRequirement()}`;
  const sectionInput = `本节：${input.chapterPath || input.sectionTitle}\n本节写作重点：${input.writingFocus || '未提供'}\n补写位置前文：\n${input.precedingText || '无'}\n其后图片的图注：${input.caption || '无'}\n补写字数：${input.minWords}～${input.maxWords} 字。`;
  return [
    { role: 'system', content: LAYOUT_SUPPLEMENT_SYSTEM },
    { role: 'user', content: sharedInput },
    { role: 'user', content: sectionInput },
  ];
}

export function buildLayoutFactsRequirement(mode?: unknown): string {
  if (mode === 'placeholder') return '核对参考材料与全局事实后仍无法确定的具体事实，以“【待填写】”标记，不自行补入具体值。';
  if (mode === 'omit') return '核对参考材料与全局事实后仍未知的具体值采用概括性表述，不补入具体数值、人员或证书。';
  return '允许结合项目背景补充设定缺失信息，但严禁与全局事实设定冲突。';
}

export interface LayoutSupplementAi {
  chat: (request: Record<string, unknown>) => Promise<string>;
}

export interface GenerateLayoutSupplementInput extends LayoutSupplementPromptInput {
  logTitle?: string;
}

/** 连续生成过渡段，校验字数与纯文本格式；超限/过短/格式错误时按桌面口径反馈重试一次。 */
export async function generateLayoutSupplement(
  ai: LayoutSupplementAi,
  input: GenerateLayoutSupplementInput,
): Promise<{ text: string; words: number }> {
  const conversation = buildLayoutSupplementMessages(input);
  let fallback: { text: string; words: number; distance: number } | null = null;
  let reason = '';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const reply = await ai.chat({
      messages: conversation,
      logTitle: input.logTitle || `格式补写-${input.sectionTitle}`,
      reject_truncated_output: true,
    });
    let text = '';
    let words = 0;
    try {
      text = normalizeLayoutSupplementText(reply);
      words = countLayoutSupplementWords(text);
    } catch (error: any) {
      reason = String(error?.message || error || '补写结果不可用');
      conversation.push(
        { role: 'assistant', content: String(reply || '') },
        { role: 'user', content: `上次输出不可用：${reason}。请修正后按原要求重新输出。` },
      );
      continue;
    }
    if (words > input.maxWords) {
      reason = `补写 ${words} 字，超过上限 ${input.maxWords} 字`;
      conversation.push(
        { role: 'assistant', content: String(reply || '') },
        { role: 'user', content: `本次补写 ${words} 字，超过上限 ${input.maxWords} 字。请删减到 ${input.minWords}～${input.maxWords} 字，只输出一段纯文本。` },
      );
      continue;
    }
    if (words < input.minWords) {
      if (!fallback || input.maxWords - words < fallback.distance) {
        fallback = { text, words, distance: input.maxWords - words };
      }
      reason = `补写 ${words} 字，少于 ${input.minWords} 字`;
      conversation.push(
        { role: 'assistant', content: String(reply || '') },
        { role: 'user', content: `本次补写 ${words} 字，少于 ${input.minWords} 字。请补充到 ${input.minWords}～${input.maxWords} 字，只输出一段纯文本。` },
      );
      continue;
    }
    return { text, words };
  }
  if (fallback) return { text: fallback.text, words: fallback.words };
  throw new Error(reason || '补写结果不可用');
}
