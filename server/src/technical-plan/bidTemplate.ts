// 商务模板抽取与字段回填（Web 版，基于 OpenXmlHelper）。
//
// 桌面流程：Agent 通读招标 Word 块结构 → 给出每个商务章节的块区间 → extract-chapters 拼出
// template-source.docx（+ template-source.chapters.json）→ scan-template-fields 扫出候选字段
// → Agent 分类 → fill-template-fields 回填。
// Web 端：用 list-blocks 取块结构，本地按标题相似度定位章节区间（无需 LLM），再调
// extract-chapters / scan-template-fields / fill-template-fields；元数据以 JSON 文件落在工作区
// technical-plan/bid-template/ 下，导出时直接读取。
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { createWorkspacePaths } from '../document/paths';
import { createTechnicalPlanStore } from './store';
import {
  collectOutlineLeaves,
  TEMPLATE_EXTRACTABLE_CONTENT_MODES,
} from './outlineModes';
import {
  getOpenXmlHelperService,
  OPENXML_ENVIRONMENT_ERROR_CODE,
  type ListBlocksSource,
  type OpenXmlHelperService,
} from '../openxml/service';

export const BID_TEMPLATE_DIR_NAME = 'bid-template';
export const BID_TEMPLATE_SOURCE_NAME = 'template-source.docx';
export const BID_TEMPLATE_CHAPTERS_NAME = 'template-source.chapters.json';
export const BID_TEMPLATE_FIELDS_NAME = 'fields.json';
export const BID_TEMPLATE_FILLED_NAME = 'template-filled.docx';
export const BID_TEMPLATE_META_NAME = 'meta.json';

/** 相对 workspace 的商务模板目录。 */
export function bidTemplateRelativeDir(): string {
  return `technical-plan/${BID_TEMPLATE_DIR_NAME}`;
}
export function bidTemplateRelativePath(name: string): string {
  return `${bidTemplateRelativeDir()}/${name}`;
}

export interface BidTemplateOutlineLeaf {
  id: string;
  title: string;
  description?: string;
  contentMode?: string;
}

// extract-chapters 请求字段：StartBlock/EndBlock/Source/SourceTitle 走默认 camelCase，
// auto_fill/rule_page 由 C# 显式 [JsonPropertyName] 指定为蛇形。
export interface LocatedBidTemplateChapter {
  id: string;
  title: string;
  source: string;
  startBlock: number;
  endBlock: number;
  auto_fill: boolean;
  rule_page?: boolean;
}

export interface BidTemplateChapterMeta {
  id: string;
  title: string;
  auto_fill: boolean;
  rule_page?: boolean;
  /** 章节在招标原件中的原始纸张方向；C# 缺省时沿用模板底稿末尾分节方向。 */
  orientation?: 'portrait' | 'landscape';
  start_block: number;
  end_block: number;
}

export interface BidTemplateMeta {
  version: 1;
  extractedAt: string;
  sourceDocxPaths: string[];
  chapters: BidTemplateChapterMeta[];
  warnings: string[];
}

const TITLE_PREFIX_PATTERNS: RegExp[] = [
  /^第[一二三四五六七八九十百千零0-9]+[章节篇部分卷]\s*/,
  /^[（(][一二三四五六七八九十0-9]+[)）]\s*/,
  /^[一二三四五六七八九十]+[、.．]\s*/,
  /^[0-9]+(\.[0-9]+)*[、.．)）]?\s*/,
  /^[①-⑳]\s*/,
];

function normalizeTitleText(value: unknown): string {
  let text = String(value || '').trim();
  text = text.replace(/^#+\s*/, '');
  for (const pattern of TITLE_PREFIX_PATTERNS) {
    const next = text.replace(pattern, '').trim();
    if (next) text = next;
  }
  return text.replace(/[\s\u3000]/g, '').replace(/[：:；;，,。.、（）()【】\[\]「」“”"'`~!！?？\-—_/\\]/g, '').toLowerCase();
}

function bigrams(text: string): Set<string> {
  const set = new Set<string>();
  for (let index = 0; index < text.length - 1; index += 1) {
    set.add(text.slice(index, index + 2));
  }
  return set;
}

function titleScore(title: string, blockText: string): number {
  const a = normalizeTitleText(title);
  const b = normalizeTitleText(blockText);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (b.startsWith(a) || a.startsWith(b)) {
    return 78 + Math.round((Math.min(a.length, b.length) / Math.max(a.length, b.length)) * 15);
  }
  if (b.includes(a)) return 70;
  if (a.includes(b) && b.length >= 4) return 66;
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (!ga.size || !gb.size) return 0;
  let common = 0;
  for (const gram of ga) if (gb.has(gram)) common += 1;
  const ratio = common / Math.min(ga.size, gb.size);
  if (ratio >= 0.85 && a.length >= 4) return 62;
  if (ratio >= 0.65 && a.length >= 5) return 50;
  return 0;
}

const MIN_TITLE_SCORE = 46;

interface BlockCandidate {
  sourceIndex: number;
  /** 块在 source.blocks 数组中的位置（与 C# BlockIndex 一致）。 */
  blockIndex: number;
  score: number;
}

function findBestBlock(leaf: BidTemplateOutlineLeaf, sources: ListBlocksSource[]): BlockCandidate | null {
  let best: BlockCandidate | null = null;
  for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
    const blocks = sources[sourceIndex]?.blocks || [];
    for (let position = 0; position < blocks.length; position += 1) {
      const block = blocks[position];
      if (block.empty || block.kind !== 'paragraph') continue;
      const text = String(block.text || '').trim();
      if (!text) continue;
      let score = titleScore(leaf.title, text);
      if (!score && leaf.description) score = Math.min(titleScore(leaf.description, text), 40);
      if (score < MIN_TITLE_SCORE) continue;
      if (block.heading) score += 8;
      if (score > (best?.score || 0)) best = { sourceIndex, blockIndex: position, score };
    }
  }
  return best;
}

function isHeadingBefore(blocks: ListBlocksSource['blocks'], index: number, startLevel: number): boolean {
  const block = blocks[index];
  if (!block) return false;
  if (block.kind !== 'paragraph') return false;
  if (!block.heading) return false;
  const level = Number(block.outline_level || 0) || 1;
  return level <= startLevel;
}

/**
 * 按标题在招标原件块结构中定位各商务章节的块区间（纯函数，便于测试）。
 *  - 每个叶子取标题最匹配的段落块作为起点；
 *  - 终点为下一个同级/更高级标题块，或下一个已定位章节的起点，或文档末尾；
 *  - 同一章起点的重复命中会被跳过并记入 warnings。
 */
export function locateChaptersInBlocks(
  leaves: BidTemplateOutlineLeaf[],
  sources: ListBlocksSource[],
): { chapters: LocatedBidTemplateChapter[]; warnings: string[] } {
  const warnings: string[] = [];
  const hits: Array<{ leaf: BidTemplateOutlineLeaf; hit: BlockCandidate }> = [];
  const usedStarts = new Map<string, string>();
  for (const leaf of leaves) {
    const hit = findBestBlock(leaf, sources);
    if (!hit) {
      warnings.push(`未在招标原件中定位到章节《${leaf.title}》`);
      continue;
    }
    const sourcePath = sources[hit.sourceIndex].path;
    const key = `${sourcePath}#${hit.blockIndex}`;
    if (usedStarts.has(key)) {
      warnings.push(`章节《${leaf.title}》与《${usedStarts.get(key)}》命中同一原文位置，已跳过`);
      continue;
    }
    usedStarts.set(key, leaf.title);
    hits.push({ leaf, hit });
  }
  const allStarts = new Map<string, Set<number>>();
  for (const { hit } of hits) {
    const sourcePath = sources[hit.sourceIndex].path;
    if (!allStarts.has(sourcePath)) allStarts.set(sourcePath, new Set());
    allStarts.get(sourcePath)!.add(hit.blockIndex);
  }
  const chapters: LocatedBidTemplateChapter[] = [];
  for (const { leaf, hit } of hits) {
    const source = sources[hit.sourceIndex];
    const blocks = source.blocks;
    const startBlock = blocks[hit.blockIndex];
    if (!startBlock) continue;
    const startLevel = startBlock.heading ? (Number(startBlock.outline_level || 0) || 1) : 0;
    const starts = allStarts.get(source.path) || new Set<number>();
    let endBlock = blocks.length;
    for (let index = hit.blockIndex + 1; index < blocks.length; index += 1) {
      if (starts.has(index) && index !== hit.blockIndex) {
        endBlock = index;
        break;
      }
      if (startLevel > 0 && isHeadingBefore(blocks, index, startLevel)) {
        endBlock = index;
        break;
      }
    }
    if (endBlock <= hit.blockIndex) endBlock = Math.min(blocks.length, hit.blockIndex + 1);
    const contentMode = String(leaf.contentMode || '');
    chapters.push({
      id: leaf.id,
      title: leaf.title,
      source: source.path,
      startBlock: hit.blockIndex,
      endBlock,
      auto_fill: contentMode === 'template-fill',
      ...(contentMode === 'rule-page' ? { rule_page: true } : {}),
    });
  }
  return { chapters, warnings };
}

/** 从大纲中挑出需要进入商务模板的叶子（可抽取类且非目录生成）。 */
export function collectTemplateOutlineLeaves(outline: unknown): BidTemplateOutlineLeaf[] {
  const leaves = collectOutlineLeaves((Array.isArray(outline) ? outline : []) as Array<Record<string, unknown>>);
  return leaves
    .map(({ item }) => item as Record<string, unknown>)
    .filter((item) => {
      const mode = String(item.contentMode ?? item.content_mode ?? '');
      return TEMPLATE_EXTRACTABLE_CONTENT_MODES.has(mode) && mode !== 'directory-generate';
    })
    .map((item) => ({
      id: String(item.id || ''),
      title: String(item.title || ''),
      description: String(item.description || ''),
      contentMode: String(item.contentMode ?? item.content_mode ?? ''),
    }))
    .filter((leaf) => leaf.id && leaf.title);
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    return JSON.parse(fsSync.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function assertHelperAvailable(service: OpenXmlHelperService): void {
  if (!service.isAvailable()) {
    const error = new Error(`Open XML 助手尚未安装：${service.executablePath}`) as Error & { code?: string };
    error.code = OPENXML_ENVIRONMENT_ERROR_CODE;
    throw error;
  }
}

/** 同步判断项目是否已抽取商务模板（供导出路由快速选择导出链路）。 */
export function hasBidTemplateFiles(projectId: number): boolean {
  try {
    const paths = createWorkspacePaths(projectId);
    const dir = path.join(paths.technicalPlanDir, BID_TEMPLATE_DIR_NAME);
    return fsSync.existsSync(path.join(dir, BID_TEMPLATE_META_NAME)) && fsSync.existsSync(path.join(dir, BID_TEMPLATE_SOURCE_NAME));
  } catch {
    return false;
  }
}

export interface BidTemplateServiceDeps {
  prisma: PrismaClient;
  openXml?: OpenXmlHelperService;
}

export interface ExtractBidTemplateResult {
  ok: true;
  meta: BidTemplateMeta;
  fieldCount: number;
  candidates: unknown[];
}

export function createBidTemplateService(deps: BidTemplateServiceDeps) {
  const service = deps.openXml || getOpenXmlHelperService();
  const store = createTechnicalPlanStore(deps.prisma);

  function pathsFor(projectId: number) {
    const paths = createWorkspacePaths(projectId);
    const dir = path.join(paths.technicalPlanDir, BID_TEMPLATE_DIR_NAME);
    return {
      workspaceDir: paths.workspaceDir,
      dir,
      sourceAbs: path.join(dir, BID_TEMPLATE_SOURCE_NAME),
      chaptersAbs: path.join(dir, BID_TEMPLATE_CHAPTERS_NAME),
      fieldsAbs: path.join(dir, BID_TEMPLATE_FIELDS_NAME),
      filledAbs: path.join(dir, BID_TEMPLATE_FILLED_NAME),
      metaAbs: path.join(dir, BID_TEMPLATE_META_NAME),
    };
  }

  /** 抽取商务模板：定位章节 → extract-chapters → scan-template-fields → 落盘元数据与候选字段。 */
  async function extractBidTemplate(projectId: number): Promise<ExtractBidTemplateResult> {
    assertHelperAvailable(service);
    const plan = await store.loadTechnicalPlan(projectId);
    const outline = (plan.outlineData as { outline?: unknown[] } | null)?.outline || [];
    const leaves = collectTemplateOutlineLeaves(outline);
    if (!leaves.length) {
      throw new Error('当前大纲中没有可抽取到商务模板的章节（请先按完整投标文件或商务标独立成册模式生成目录）。');
    }
    const docxPaths = await store.listTenderSourceDocxRelativePaths(projectId);
    if (!docxPaths.length) {
      throw new Error('未找到招标原件 Word：请上传 Word 原件或文字版 PDF（导入时会自动预转 Word）；扫描件 PDF 无法提取商务模板。');
    }
    const files = pathsFor(projectId);
    const workspaceDir = files.workspaceDir;
    await fs.mkdir(files.dir, { recursive: true });

    const blocks = await service.listBlocks(workspaceDir, docxPaths);
    const located = locateChaptersInBlocks(leaves, blocks.sources);
    if (!located.chapters.length) {
      throw new Error(`未能在大纲与招标原件之间定位商务章节：${located.warnings.slice(0, 3).join('；') || '无匹配章节'}`);
    }
    const outputRel = bidTemplateRelativePath(BID_TEMPLATE_SOURCE_NAME);
    await service.runJob(workspaceDir, {
      action: 'extract-chapters',
      request: { sources: docxPaths, chapters: located.chapters, output: outputRel },
      timeoutMs: 10 * 60 * 1000,
    });
    const chapterFile = await fs.readFile(files.chaptersAbs, 'utf8').catch(() => '');
    const parsedChapters = chapterFile ? JSON.parse(chapterFile) as { chapters?: BidTemplateChapterMeta[] } : {};
    const chapters: BidTemplateChapterMeta[] = Array.isArray(parsedChapters.chapters) && parsedChapters.chapters.length
      ? parsedChapters.chapters.map((chapter) => ({
        id: String(chapter.id || ''),
        title: String(chapter.title || ''),
        auto_fill: chapter.auto_fill !== false,
        ...(chapter.rule_page ? { rule_page: true } : {}),
        ...(chapter.orientation === 'landscape' || chapter.orientation === 'portrait' ? { orientation: chapter.orientation } : {}),
        start_block: Number(chapter.start_block || 0),
        end_block: Number(chapter.end_block || 0),
      }))
      : located.chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        auto_fill: chapter.auto_fill,
        ...(chapter.rule_page ? { rule_page: true } : {}),
        start_block: chapter.startBlock,
        end_block: chapter.endBlock,
      }));

    // 扫描候选字段；扫描失败不阻断模板抽取（仍可整本导出原样商务章节）。
    let candidates: unknown[] = [];
    const warnings = [...located.warnings];
    try {
      const scanned = await service.scanTemplateFields(workspaceDir, outputRel);
      candidates = Array.isArray((scanned.payload as { candidates?: unknown[] }).candidates)
        ? (scanned.payload as { candidates: unknown[] }).candidates
        : [];
      await fs.writeFile(files.fieldsAbs, JSON.stringify({ ...scanned.payload, scannedAt: new Date().toISOString() }, null, 2), 'utf8');
    } catch (error) {
      warnings.push(`模板字段扫描失败：${error instanceof Error ? error.message : String(error)}`);
    }

    const meta: BidTemplateMeta = {
      version: 1,
      extractedAt: new Date().toISOString(),
      sourceDocxPaths: docxPaths,
      chapters,
      warnings,
    };
    await fs.writeFile(files.metaAbs, JSON.stringify(meta, null, 2), 'utf8');
    // 章节调整后旧填写结果作废。
    await fs.rm(files.filledAbs, { force: true }).catch(() => undefined);
    return { ok: true, meta, fieldCount: candidates.length, candidates };
  }

  async function readBidTemplateState(projectId: number): Promise<{
    meta: BidTemplateMeta | null;
    fields: Record<string, unknown> | null;
    hasFilled: boolean;
  }> {
    const files = pathsFor(projectId);
    const meta = readJsonFile<BidTemplateMeta | null>(files.metaAbs, null);
    const fields = readJsonFile<Record<string, unknown> | null>(files.fieldsAbs, null);
    let hasFilled = false;
    try {
      await fs.access(files.filledAbs);
      hasFilled = true;
    } catch {
      hasFilled = false;
    }
    return { meta, fields, hasFilled };
  }

  /** 保存字段值并回填生成 template-filled.docx（values 需为 C# fill-template-fields 的字段值形状）。 */
  async function saveBidTemplateFields(projectId: number, values: unknown[]): Promise<{ ok: true; filled: boolean; fieldCount: number }> {
    assertHelperAvailable(service);
    const files = pathsFor(projectId);
    try {
      await fs.access(files.sourceAbs);
    } catch {
      throw new Error('尚未生成商务模板，请先执行商务模板抽取。');
    }
    const normalized = (Array.isArray(values) ? values : []).filter((item) => item && typeof item === 'object') as Array<Record<string, unknown>>;
    await service.fillTemplateFields(files.workspaceDir, {
      input: bidTemplateRelativePath(BID_TEMPLATE_SOURCE_NAME),
      output: bidTemplateRelativePath(BID_TEMPLATE_FILLED_NAME),
      values: normalized,
    });
    return { ok: true, filled: true, fieldCount: normalized.length };
  }

  /**
   * 导出时解析商务模板：优先使用已填写的 template-filled.docx，其次原始 template-source.docx；
   * 章节范围取 meta.chapters（按当前大纲活跃章节过滤）。
   */
  async function resolveBidTemplateForExport(projectId: number, activeChapterIds?: Set<string>): Promise<{
    input: string;
    chapters: BidTemplateChapterMeta[];
  } | null> {
    const files = pathsFor(projectId);
    const meta = readJsonFile<BidTemplateMeta | null>(files.metaAbs, null);
    if (!meta || !Array.isArray(meta.chapters) || !meta.chapters.length) return null;
    let input = '';
    try {
      await fs.access(files.filledAbs);
      input = bidTemplateRelativePath(BID_TEMPLATE_FILLED_NAME);
    } catch {
      try {
        await fs.access(files.sourceAbs);
        input = bidTemplateRelativePath(BID_TEMPLATE_SOURCE_NAME);
      } catch {
        return null;
      }
    }
    const chapters = activeChapterIds
      ? meta.chapters.filter((chapter) => !chapter.id || activeChapterIds.has(chapter.id))
      : meta.chapters;
    if (!chapters.length) return null;
    return { input, chapters };
  }

  return {
    extractBidTemplate,
    readBidTemplateState,
    saveBidTemplateFields,
    resolveBidTemplateForExport,
  };
}
