// 正文配图阶段编排（不依赖 runner 内部状态）：规划 → 配额挑选 → 按生成方式生成（SVG / HTML / AI）→ 插入 Markdown 正文。
// runner 负责阶段状态、统计与持久化，本模块只做业务编排，便于单测与复用（如"仅重新配图"）。
import crypto from 'node:crypto';
import { generateAiFigure, type AiImageResult } from './aiFigure';
import { insertFigureIntoMarkdown, stripGeneratedFigures } from './insert';
import { planSectionFigures, selectFiguresWithinBudget, type FigureKind, type PlannedFigure } from './plan';
import { generateHtmlFigure, generateSvgFigure } from './svgFigure';
import {
  allocateImageLayoutQuota,
  type ImageLayoutOptions,
  type ImageLayoutQuota,
} from './imageLayout';

export function resolveIllustrationPromptAppendices(monochrome: boolean): { image: string; ai: string } {
  if (!monochrome) return { image: '', ai: '' };
  return {
    image: '暗标纯黑白灰阶工程示意图，严禁出现任何彩色色值或企业名称徽标。',
    ai: '纯黑白单色线条工程图，白底黑灰线条，严禁彩色与文字水印。',
  };
}

export type IllustrationPlanKind = 'ai' | 'mermaid' | 'html';

export interface IllustrationPlanGenerationState {
  status: 'pending' | 'running' | 'success' | 'error';
  mode?: 'normal' | 'agent';
  code?: string;
  source_path?: string;
  asset_url?: string;
  attempts?: number;
  error?: string;
  updated_at?: string;
}

export interface IllustrationPlanItemState {
  item_id: string;
  kind: IllustrationPlanKind;
  image_type: string;
  title: string;
  section_ids: string[];
  placement: 'before' | 'after';
  priority: number;
  generation?: IllustrationPlanGenerationState;
}

export interface ContentIllustrationPlanState {
  plan_version: number;
  revision: string;
  items: IllustrationPlanItemState[];
  updated_at?: string;
}

export interface IllustrationStageSection {
  id: string;
  title: string;
  content: string;
}

export interface IllustrationStageAi {
  collectJsonResponse: (request: Record<string, unknown>) => Promise<unknown>;
  chat: (request: Record<string, unknown>) => Promise<string>;
  generateImage?: (request: Record<string, unknown>) => Promise<AiImageResult>;
  isImageModelAvailable?: () => boolean;
}

export interface IllustrationKindBudgets {
  ai?: number;
  /** 对应客户端 mermaid（SVG 图片）上限 */
  mermaid?: number;
  /** 兼容别名：svg 上限 */
  svg?: number;
  html?: number;
}

export interface IllustrationStageDeps {
  workspaceDir: string;
  ai: IllustrationStageAi;
  sections: IllustrationStageSection[];
  /** 全文配图总上限 */
  maxFigures: number;
  /** 单小节最多规划几张，默认 3（覆盖 SVG / HTML / AI 三类各 1 张） */
  maxPerSection?: number;
  /** 分生成方式上限（客户端键 ai / mermaid / html）；未传时仅启用 SVG 且上限为 maxFigures */
  kindBudgets?: IllustrationKindBudgets;
  /** HTML 引擎允许的图片类型 */
  htmlImageTypes?: string[];
  /** 暗标模式：配图提示词与 infographic 渲染切换为灰阶黑白。 */
  monochrome?: boolean;
  /** 桌面配图布局份额选项（imageQuantity + use*ImageLayout）；未传时保持旧行为。 */
  imageLayout?: ImageLayoutOptions | null;
  /** 仅重新配图：先移除正文中已有的生成图再重新规划（不跳过已有配图的小节） */
  replaceExisting?: boolean;
  /** 跨小节并发生成数，默认 2 */
  concurrency?: number;
  isPauseRequested?: () => boolean;
  createPauseError?: () => Error;
  onPhase?: (phase: 'illustration-planning' | 'illustration-generating', info: { total: number }) => Promise<void> | void;
  onPlanProgress?: (info: {
    completed: number;
    total: number;
    candidates: number;
    candidatesByKind: Record<IllustrationPlanKind, number>;
  }) => void;
  onFigureProgress?: (info: {
    completed: number;
    total: number;
    success: number;
    failed: number;
    kind?: IllustrationPlanKind;
    kindStats: Record<IllustrationPlanKind, { completed: number; total: number }>;
  }) => void;
  onSectionUpdated?: (info: { sectionId: string; content: string; figure: { assetUrl: string; caption: string } }) => Promise<void> | void;
  onPlanUpdated?: (plan: ContentIllustrationPlanState) => Promise<void> | void;
  log?: (message: string) => void;
}

export interface IllustrationStageResult {
  ran: boolean;
  planned: number;
  selected: number;
  generated: number;
  failed: number;
  errors: string[];
  plannedByKind: Record<IllustrationPlanKind, number>;
  selectedByKind: Record<IllustrationPlanKind, number>;
  generatedByKind: Record<IllustrationPlanKind, number>;
  failedByKind: Record<IllustrationPlanKind, number>;
  plan: ContentIllustrationPlanState | null;
  /** 传入了配图布局选项时返回每节分配到的布局与张数上限。 */
  imageLayoutQuota?: ImageLayoutQuota;
}

interface PlannedEntry {
  sectionId: string;
  sectionTitle: string;
  figure: PlannedFigure;
}

interface SelectedEntry extends PlannedEntry {
  planKind: IllustrationPlanKind;
  itemId: string;
}

interface StageTarget {
  id: string;
  title: string;
  /** 原始正文（用于比较是否需要保存） */
  content: string;
  /** 实际用于规划/插图的正文（replaceExisting 时已移除旧生成图） */
  baseContent: string;
}

const EXISTING_FIGURE_PATTERN = /yibiao-asset:\/\/generated-images\//;

function emptyKindRecord(): Record<IllustrationPlanKind, number> {
  return { ai: 0, mermaid: 0, html: 0 };
}

function planKindOf(kind: FigureKind): IllustrationPlanKind {
  return kind === 'svg' ? 'mermaid' : kind;
}

function nowIso(): string {
  return new Date().toISOString();
}

function clonePlan(plan: ContentIllustrationPlanState): ContentIllustrationPlanState {
  return JSON.parse(JSON.stringify(plan)) as ContentIllustrationPlanState;
}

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

function normalizeCap(value: unknown): number | null {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(50, Math.round(num)));
}

function resolveEnabledKinds(deps: IllustrationStageDeps, maxFigures: number): { enabled: FigureKind[]; caps: Partial<Record<FigureKind, number>> } {
  const enabled: FigureKind[] = [];
  const caps: Partial<Record<FigureKind, number>> = {};
  if (!deps.kindBudgets) {
    if (maxFigures > 0) {
      enabled.push('svg');
      caps.svg = maxFigures;
    }
    return { enabled, caps };
  }
  const svgCap = normalizeCap(deps.kindBudgets.mermaid ?? deps.kindBudgets.svg);
  if (svgCap === null ? maxFigures > 0 : svgCap > 0) {
    enabled.push('svg');
    caps.svg = svgCap ?? maxFigures;
  }
  const aiAvailable = Boolean(deps.ai.generateImage && (deps.ai.isImageModelAvailable ? deps.ai.isImageModelAvailable() : true));
  const aiCap = normalizeCap(deps.kindBudgets.ai);
  if (aiAvailable && aiCap !== null && aiCap > 0) {
    enabled.push('ai');
    caps.ai = aiCap;
  }
  const htmlCap = normalizeCap(deps.kindBudgets.html);
  if (htmlCap !== null && htmlCap > 0) {
    enabled.push('html');
    caps.html = htmlCap;
  }
  return { enabled, caps };
}

/**
 * 执行配图阶段。已有生成图的小节默认跳过（避免重跑时重复配图；replaceExisting 时先移除旧图再重跑）；
 * 单张规划/生成失败只记录不中断整轮；暂停请求会在小节/图片之间生效。
 */
export async function runIllustrationStage(deps: IllustrationStageDeps): Promise<IllustrationStageResult> {
  const result: IllustrationStageResult = {
    ran: false,
    planned: 0,
    selected: 0,
    generated: 0,
    failed: 0,
    errors: [],
    plannedByKind: emptyKindRecord(),
    selectedByKind: emptyKindRecord(),
    generatedByKind: emptyKindRecord(),
    failedByKind: emptyKindRecord(),
    plan: null,
  };
  const maxFigures = Math.max(0, Math.round(Number(deps.maxFigures) || 0));
  const { enabled, caps } = resolveEnabledKinds(deps, maxFigures);
  if (maxFigures <= 0 || !enabled.length) return result;

  const replaceExisting = Boolean(deps.replaceExisting);
  const targets: StageTarget[] = deps.sections
    .map((section) => {
      const original = String(section.content || '');
      const baseContent = replaceExisting ? stripGeneratedFigures(original) : original;
      return { id: section.id, title: section.title, content: original, baseContent };
    })
    .filter((section) => section.baseContent.trim() && (replaceExisting || !EXISTING_FIGURE_PATTERN.test(section.content)));
  if (!targets.length) return result;

  result.ran = true;
  const imageLayoutQuota = deps.imageLayout
    ? allocateImageLayoutQuota(deps.imageLayout, targets.map((section) => section.id))
    : null;
  if (imageLayoutQuota) result.imageLayoutQuota = imageLayoutQuota;
  const layoutLimitBySection = new Map(
    (imageLayoutQuota?.assignments || []).map((item) => [item.sectionId, item.maxFigures]),
  );
  const baseMaxPerSection = Math.max(1, Math.min(imageLayoutQuota ? 4 : 3, Math.round(Number(deps.maxPerSection) || 3)));

  // ── 规划阶段 ──────────────────────────────────────────────────────────────
  await deps.onPhase?.('illustration-planning', { total: targets.length });
  const planned: PlannedEntry[] = [];
  let completedSections = 0;
  for (const section of targets) {
    throwIfPaused(deps);
    try {
      const sectionMaxFigures = Math.max(
        1,
        Math.min(baseMaxPerSection, layoutLimitBySection.get(section.id) ?? baseMaxPerSection),
      );
      const figures = await planSectionFigures({
        collectJsonResponse: deps.ai.collectJsonResponse as never,
        sectionTitle: section.title,
        content: section.baseContent,
        maxFigures: sectionMaxFigures,
        sectionId: section.id,
        enabledKinds: enabled,
        htmlImageTypes: deps.htmlImageTypes,
      });
      for (const figure of figures) {
        planned.push({ sectionId: section.id, sectionTitle: section.title, figure });
        result.plannedByKind[planKindOf(figure.kind)] += 1;
      }
    } catch (error) {
      if (isAbortLike(error)) throw error;
      const message = `配图规划失败：${section.id} ${section.title || '未命名章节'}，${(error as Error).message || '模型返回无效'}`;
      result.errors.push(message);
      deps.log?.(message);
    }
    completedSections += 1;
    deps.onPlanProgress?.({
      completed: completedSections,
      total: targets.length,
      candidates: planned.length,
      candidatesByKind: { ...result.plannedByKind },
    });
  }
  result.planned = planned.length;

  // ── 配额挑选（总配额 + 分方式上限）──────────────────────────────────────────
  const selectedRaw = selectFiguresWithinBudget(planned, maxFigures, caps);
  if (!selectedRaw.length) return result;

  // ── 构造配图计划状态 ──────────────────────────────────────────────────────
  const plan: ContentIllustrationPlanState = {
    plan_version: 1,
    revision: `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`,
    items: [],
    updated_at: nowIso(),
  };
  const sequenceBySectionKind = new Map<string, number>();
  const selected: SelectedEntry[] = selectedRaw.map((entry, index) => {
    const planKind = planKindOf(entry.figure.kind);
    const seqKey = `${entry.sectionId}|${planKind}`;
    const seq = (sequenceBySectionKind.get(seqKey) || 0) + 1;
    sequenceBySectionKind.set(seqKey, seq);
    const itemId = `${entry.sectionId}-${planKind}-${seq}`;
    plan.items.push({
      item_id: itemId,
      kind: planKind,
      image_type: entry.figure.imageType || (planKind === 'mermaid' ? 'SVG 图片' : planKind === 'html' ? 'HTML 图片' : 'AI 图片'),
      title: entry.figure.caption || '配图',
      section_ids: [entry.sectionId],
      placement: 'after',
      priority: index + 1,
      generation: { status: 'pending', mode: 'normal', updated_at: nowIso() },
    });
    result.selectedByKind[planKind] += 1;
    return { ...entry, planKind, itemId };
  });
  result.selected = selected.length;
  result.plan = plan;
  await deps.onPlanUpdated?.(clonePlan(plan));

  const itemById = new Map(plan.items.map((item) => [item.item_id, item]));
  const kindTotals = { ...result.selectedByKind };

  async function updateItemGeneration(itemId: string, patch: IllustrationPlanGenerationState): Promise<void> {
    const item = itemById.get(itemId);
    if (!item) return;
    item.generation = { ...(item.generation || {}), ...patch, updated_at: nowIso() };
    plan.updated_at = nowIso();
    await deps.onPlanUpdated?.(clonePlan(plan));
  }

  // ── 生成阶段 ──────────────────────────────────────────────────────────────
  await deps.onPhase?.('illustration-generating', { total: selected.length });
  const bySection = new Map<string, SelectedEntry[]>();
  for (const entry of selected) {
    const list = bySection.get(entry.sectionId);
    if (list) list.push(entry);
    else bySection.set(entry.sectionId, [entry]);
  }
  let generatedCount = 0;
  let failedCount = 0;
  let pauseDetected = false;

  await runWithConcurrency([...bySection.values()], Number(deps.concurrency) || 2, async (entries) => {
    if (deps.isPauseRequested?.()) {
      pauseDetected = true;
      return;
    }
    const section = targets.find((item) => item.id === entries[0].sectionId);
    if (!section) return;
    let content = section.baseContent;
    let lastFigure: { assetUrl: string; caption: string } | null = null;
    for (const entry of entries) {
      if (deps.isPauseRequested?.()) {
        pauseDetected = true;
        break;
      }
      await updateItemGeneration(entry.itemId, { status: 'running', mode: 'normal' });
      try {
        const generated = await generateSelectedEntry(entry, section.id, deps);
        content = insertFigureIntoMarkdown(content, {
          assetUrl: generated.assetUrl,
          caption: entry.figure.caption,
          insertAfter: entry.figure.insertAfter,
        });
        lastFigure = { assetUrl: generated.assetUrl, caption: entry.figure.caption };
        generatedCount += 1;
        result.generatedByKind[entry.planKind] += 1;
        await updateItemGeneration(entry.itemId, {
          status: 'success',
          mode: 'normal',
          ...(generated.sourcePath ? { source_path: generated.sourcePath } : {}),
          asset_url: generated.assetUrl,
          ...(generated.attempts ? { attempts: generated.attempts } : {}),
          error: undefined,
        });
      } catch (error) {
        if (isAbortLike(error)) {
          await updateItemGeneration(entry.itemId, { status: 'pending', mode: 'normal' });
          pauseDetected = true;
          break;
        }
        failedCount += 1;
        result.failedByKind[entry.planKind] += 1;
        const message = `配图生成失败：${section.id} ${section.title || '未命名章节'}，${(error as Error).message || '未知错误'}`;
        result.errors.push(message);
        deps.log?.(message);
        await updateItemGeneration(entry.itemId, { status: 'error', mode: 'normal', error: (error as Error).message || '未知错误' });
      }
      const completed = generatedCount + failedCount;
      deps.onFigureProgress?.({
        completed,
        total: selected.length,
        success: generatedCount,
        failed: failedCount,
        kind: entry.planKind,
        kindStats: {
          ai: { completed: result.generatedByKind.ai + result.failedByKind.ai, total: kindTotals.ai },
          mermaid: { completed: result.generatedByKind.mermaid + result.failedByKind.mermaid, total: kindTotals.mermaid },
          html: { completed: result.generatedByKind.html + result.failedByKind.html, total: kindTotals.html },
        },
      });
    }
    // 已完成的配图先回写正文，再响应暂停，避免暂停丢图。
    if (lastFigure && content !== section.content) {
      await deps.onSectionUpdated?.({ sectionId: section.id, content, figure: lastFigure });
    }
    if (deps.isPauseRequested?.()) pauseDetected = true;
  });

  result.generated = generatedCount;
  result.failed = failedCount;
  result.plan = clonePlan(plan);
  if (pauseDetected) {
    throw deps.createPauseError?.() || new Error('正文配图已暂停');
  }
  return result;
}

async function generateSelectedEntry(
  entry: SelectedEntry,
  sectionId: string,
  deps: IllustrationStageDeps,
): Promise<{ assetUrl: string; sourcePath?: string; attempts?: number }> {
  const { figure } = entry;
  const monochrome = deps.monochrome === true;
  const appendices = resolveIllustrationPromptAppendices(monochrome);
  if (figure.kind === 'svg') {
    const generated = await generateSvgFigure(
      { svgMode: figure.svgMode as never, frameSize: figure.frameSize, prompt: figure.prompt, caption: figure.caption },
      {
        chat: deps.ai.chat as never,
        workspaceDir: deps.workspaceDir,
        logTitlePrefix: `正文配图-${sectionId}`,
        appendix: appendices.image,
        monochrome,
      },
    );
    return { assetUrl: generated.asset.assetUrl, sourcePath: generated.sourcePath, attempts: generated.attempts };
  }
  if (figure.kind === 'html') {
    const generated = await generateHtmlFigure(
      { frameSize: figure.frameSize, prompt: figure.prompt, caption: figure.caption },
      {
        chat: deps.ai.chat as never,
        workspaceDir: deps.workspaceDir,
        logTitlePrefix: `正文配图-${sectionId}`,
        appendix: appendices.image,
      },
    );
    return { assetUrl: generated.asset.assetUrl, sourcePath: generated.sourcePath, attempts: generated.attempts };
  }
  if (!deps.ai.generateImage) throw new Error('未配置可用的 AI 生图服务');
  const generated = await generateAiFigure(
    { prompt: figure.prompt, style: figure.style, frameSize: figure.frameSize, title: figure.caption, caption: figure.caption },
    { generateImage: deps.ai.generateImage, workspaceDir: deps.workspaceDir, appendix: appendices.ai },
  );
  return { assetUrl: generated.asset.assetUrl, attempts: generated.attempts };
}
