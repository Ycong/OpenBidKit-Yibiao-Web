// 正文配图阶段编排（不依赖 runner 内部状态）：规划 → 配额挑选 → 生成 SVG 配图 → 插入 Markdown 正文。
// runner 负责阶段状态、统计与持久化，本模块只做业务编排，便于单测与复用（如"仅重新配图"）。
import { insertFigureIntoMarkdown } from './insert';
import { planSectionFigures, selectFiguresWithinBudget, type PlannedFigure } from './plan';
import { generateSvgFigure } from './svgFigure';

export interface IllustrationStageSection {
  id: string;
  title: string;
  content: string;
}

export interface IllustrationStageAi {
  collectJsonResponse: (request: Record<string, unknown>) => Promise<unknown>;
  chat: (request: Record<string, unknown>) => Promise<string>;
}

export interface IllustrationStageDeps {
  workspaceDir: string;
  ai: IllustrationStageAi;
  sections: IllustrationStageSection[];
  /** 全文配图总上限 */
  maxFigures: number;
  /** 单小节最多规划几张，默认 2 */
  maxPerSection?: number;
  /** 跨小节并发生成数，默认 2 */
  concurrency?: number;
  isPauseRequested?: () => boolean;
  createPauseError?: () => Error;
  onPhase?: (phase: 'illustration-planning' | 'illustration-generating', info: { total: number }) => Promise<void> | void;
  onPlanProgress?: (info: { completed: number; total: number; candidates: number }) => void;
  onFigureProgress?: (info: { completed: number; total: number; success: number; failed: number }) => void;
  onSectionUpdated?: (info: { sectionId: string; content: string; figure: { assetUrl: string; caption: string } }) => Promise<void> | void;
  log?: (message: string) => void;
}

export interface IllustrationStageResult {
  ran: boolean;
  planned: number;
  selected: number;
  generated: number;
  failed: number;
  errors: string[];
}

interface PlannedEntry {
  sectionId: string;
  sectionTitle: string;
  figure: PlannedFigure;
}

const EXISTING_FIGURE_PATTERN = /yibiao-asset:\/\/generated-images\//;

function isAbortLike(error: unknown): boolean {
  const message = String((error as Error)?.message || '');
  return /暂停|取消|paused|abort/i.test(message) || (error as Error)?.name === 'AbortError';
}

function throwIfPaused(deps: IllustrationStageDeps): void {
  if (deps.isPauseRequested?.()) {
    throw deps.createPauseError?.() || new Error('正文配图已暂停');
  }
}

async function runWithConcurrency<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  const limit = Math.max(1, Math.min(items.length || 1, Math.round(concurrency) || 1));
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

/**
 * 执行配图阶段。已有生成图的小节会跳过（避免重跑时重复配图）；
 * 单张规划/生成失败只记录不中断整轮；暂停请求会在小节/图片之间生效。
 */
export async function runIllustrationStage(deps: IllustrationStageDeps): Promise<IllustrationStageResult> {
  const result: IllustrationStageResult = { ran: false, planned: 0, selected: 0, generated: 0, failed: 0, errors: [] };
  const maxFigures = Math.max(0, Math.round(Number(deps.maxFigures) || 0));
  const targets = deps.sections
    .map((section) => ({ ...section, content: String(section.content || '') }))
    .filter((section) => section.content.trim() && !EXISTING_FIGURE_PATTERN.test(section.content));
  if (maxFigures <= 0 || !targets.length) return result;

  result.ran = true;
  const maxPerSection = Math.max(1, Math.min(3, Math.round(Number(deps.maxPerSection) || 2)));

  // ── 规划阶段 ──────────────────────────────────────────────────────────────
  await deps.onPhase?.('illustration-planning', { total: targets.length });
  const planned: PlannedEntry[] = [];
  let completedSections = 0;
  for (const section of targets) {
    throwIfPaused(deps);
    try {
      const figures = await planSectionFigures({
        collectJsonResponse: deps.ai.collectJsonResponse as never,
        sectionTitle: section.title,
        content: section.content,
        maxFigures: maxPerSection,
        sectionId: section.id,
      });
      for (const figure of figures) planned.push({ sectionId: section.id, sectionTitle: section.title, figure });
    } catch (error) {
      if (isAbortLike(error)) throw error;
      const message = `配图规划失败：${section.id} ${section.title || '未命名章节'}，${(error as Error).message || '模型返回无效'}`;
      result.errors.push(message);
      deps.log?.(message);
    }
    completedSections += 1;
    deps.onPlanProgress?.({ completed: completedSections, total: targets.length, candidates: planned.length });
  }
  result.planned = planned.length;

  // ── 配额挑选 ──────────────────────────────────────────────────────────────
  const selected = selectFiguresWithinBudget(planned, maxFigures);
  result.selected = selected.length;
  if (!selected.length) return result;

  // ── 生成阶段 ──────────────────────────────────────────────────────────────
  await deps.onPhase?.('illustration-generating', { total: selected.length });
  const bySection = new Map<string, PlannedEntry[]>();
  for (const entry of selected) {
    const list = bySection.get(entry.sectionId);
    if (list) list.push(entry);
    else bySection.set(entry.sectionId, [entry]);
  }
  let generatedCount = 0;
  let failedCount = 0;

  await runWithConcurrency([...bySection.values()], Number(deps.concurrency) || 2, async (entries) => {
    throwIfPaused(deps);
    const section = targets.find((item) => item.id === entries[0].sectionId);
    if (!section) return;
    let content = section.content;
    let lastFigure: { assetUrl: string; caption: string } | null = null;
    for (const entry of entries) {
      throwIfPaused(deps);
      try {
        const generated = await generateSvgFigure(
          { svgMode: entry.figure.svgMode, frameSize: entry.figure.frameSize, prompt: entry.figure.prompt, caption: entry.figure.caption },
          {
            chat: deps.ai.chat as never,
            workspaceDir: deps.workspaceDir,
            logTitlePrefix: `正文配图-${section.id}`,
          },
        );
        content = insertFigureIntoMarkdown(content, {
          assetUrl: generated.asset.assetUrl,
          caption: entry.figure.caption,
          insertAfter: entry.figure.insertAfter,
        });
        lastFigure = { assetUrl: generated.asset.assetUrl, caption: entry.figure.caption };
        generatedCount += 1;
      } catch (error) {
        if (isAbortLike(error)) throw error;
        failedCount += 1;
        const message = `配图生成失败：${section.id} ${section.title || '未命名章节'}，${(error as Error).message || '未知错误'}`;
        result.errors.push(message);
        deps.log?.(message);
      }
      deps.onFigureProgress?.({ completed: generatedCount + failedCount, total: selected.length, success: generatedCount, failed: failedCount });
    }
    if (lastFigure && content !== section.content) {
      await deps.onSectionUpdated?.({ sectionId: section.id, content, figure: lastFigure });
    }
  });

  result.generated = generatedCount;
  result.failed = failedCount;
  return result;
}
