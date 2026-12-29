// 把生成的配图插入 Markdown 正文：图片 + “图：图注”段落。
// 导出时 docxBuilder 会把“图：”开头的段落识别为图注样式（getCaptionRunMarks / getCaptionParagraphOptions）。
import { buildAssetUrl, GENERATED_IMAGES_BUCKET } from './assets';

export interface FigureInsertInput {
  assetUrl: string;
  caption?: string;
  /** 正文中定位插入位置的原文片段（段落开头若干字） */
  insertAfter?: string;
}

function normalizeCaption(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^图\s*[:：]\s*/, '')
    .slice(0, 60);
}

function collapseWhitespace(value: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function buildFigureMarkdown(input: { assetUrl: string; caption?: string }): string {
  const caption = normalizeCaption(input.caption);
  const alt = caption || '配图';
  const image = `![${alt}](${input.assetUrl})`;
  return caption ? `${image}\n\n图：${caption}` : image;
}

/** 把配图块插入正文：优先插在包含 insertAfter 的段落之后（跳过代码块），找不到则追加到末尾。 */
export function insertFigureIntoMarkdown(content: string, input: FigureInsertInput): string {
  const block = buildFigureMarkdown(input);
  const source = String(content || '').trim();
  if (!source) return block;

  const paragraphs = source.split(/\n{2,}/);
  const snippet = collapseWhitespace(input.insertAfter || '');
  let insertIndex = -1;
  if (snippet) {
    let inFence = false;
    for (let index = 0; index < paragraphs.length; index += 1) {
      const paragraph = paragraphs[index];
      const fenceMarks = (paragraph.match(/```/g) || []).length;
      const isFenceParagraph = inFence || fenceMarks > 0;
      if (!isFenceParagraph && collapseWhitespace(paragraph).includes(snippet)) {
        insertIndex = index;
        break;
      }
      if (fenceMarks % 2 === 1) inFence = !inFence;
    }
  }

  if (insertIndex < 0) {
    return `${source}\n\n${block}`;
  }
  paragraphs.splice(insertIndex + 1, 0, block);
  return paragraphs.join('\n\n');
}

/** 把已保存的生成图文件名转为正文引用的 yibiao-asset:// 地址。 */
export function generatedImageRef(fileName: string): string {
  return buildAssetUrl(GENERATED_IMAGES_BUCKET, fileName);
}

const GENERATED_IMAGE_PARAGRAPH = /^!\[[^\]]*\]\(yibiao-asset:\/\/generated-images\/[^)]+\)$/;
const FIGURE_CAPTION_PARAGRAPH = /^图\s*[:：]/;

/** 移除正文中由配图阶段插入的生成图块（图片段落 + 紧随其后的“图：”图注段落）；保留其他内容与排版。 */
export function stripGeneratedFigures(content: string): string {
  const source = String(content || '');
  if (!source.trim()) return source;
  const paragraphs = source.split(/\n{2,}/);
  const kept: string[] = [];
  let skipCaption = false;
  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (skipCaption && FIGURE_CAPTION_PARAGRAPH.test(trimmed)) {
      skipCaption = false;
      continue;
    }
    skipCaption = false;
    if (GENERATED_IMAGE_PARAGRAPH.test(trimmed)) {
      skipCaption = true;
      continue;
    }
    kept.push(paragraph);
  }
  return kept.join('\n\n');
}
