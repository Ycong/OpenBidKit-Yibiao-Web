// 正文框架 v2 执行器（Web 适配层）。
//
// 范围（默认旧 runner 不变；显式 contentFramework='v2' 才启用）：
//  - ai-generate / 工程附表（注入 appendix-specs 原表规格，强制 Markdown 表格且豁免去表格）/ 兜底模式：
//    编排（复用旧提示词）+ 正文生成 + 镜像搬运；
//  - rule-page、priced-boq、bid-opening-summary、itemized-pricing、energy-eco-list、product-config-list：
//    复用 Web 商务表格生成器（generateBusinessTableContent）；
//  - flow:audit：普通（非 Agent）一致性审计 + 局部替换修复（复用 contentGenerationHelpers）；
//  - flow:layout-check：Markdown 结构确定性自检（表格列数/代码围栏/空正文）；
//    生成选项 layoutCheck=true 时额外试导出 docx 并做 Word 页栏留白检测，
//    在 ai-generate 节图片前自动补写过渡段并重新导出复查；
//  - flow:table-cleanup：tableRequirement=none 时把 Markdown/HTML 表格改写为普通文字；
//  - flow:restore：已有方案扩写工作流读取原方案、按原文段还原到目录，并基于还原底稿优化扩写；
//  - flow:original-coverage：原方案覆盖审计与局部补写（普通修复模式）；
//  - 配图：复用 illustration/stage（与旧 runner 同一引擎）；
//  - word-convert / business-render：Web 导出阶段负责，本阶段跳过。
//
// 明确回退旧 runner 的场景（预检，不写任何状态）：
//  - 目标小节局部重试 / 内容矫正 / 仅重新配图 / 失败局部重试；
//  - 旧 v2 未保存 frameworkVersion 的暂停任务恢复；
//  - 一致性修复模式为 agent；
//  - 目录字数控制（最小/最大/每节字数）启用（需要旧扩写与压缩流程）。
import type { TaskRunner, TaskRunnerContext, DesktopAiService } from '../types';
import {
  buildChapterContentMessages,
  buildChapterContentPlanMessages,
  buildOriginalMaterialRestoreMessages,
  buildOriginalRestoreRepairMessages,
  buildRestoredChapterContentMessages,
  buildOriginalCoverageAuditMessages,
  buildOriginalCoverageAuditJsonRepairMessages,
  buildOriginalCoverageRepairMessages,
  buildContentExpansionRepairMessages,
  escapeSectionAttribute,
  formatChapterPath,
  formatOriginalCoverageSources,
  buildConsistencyAuditMessages,
  buildConsistencyAuditRepairMessages,
  buildConsistencyRepairJsonRepairMessages,
  buildConsistencyRepairMessages,
  createStoredContentPlan,
  createContentGenerationPausedError,
  formatBidAnalysisFactsForPrompt,
  formatGlobalFactTitlesForPrompt,
  formatGlobalFactsForPrompt,
  isAiQueueScopePausedError,
  isPauseLikeError,
  loadContentKnowledgeContentMap,
  loadContentKnowledgeItems,
  normalizeConsistencyAuditResponse,
  normalizeConsistencyRepairResponse,
  normalizeContentPlan,
  normalizeGeneratedMarkdown,
  normalizeLeafContentForSave,
  normalizeOriginalMaterial,
  normalizeOriginalPlanCoverageRepairMode,
  normalizeOriginalCoverageAuditResponse,
  normalizeOriginalRestoreAssignments,
  normalizeContentExpansionPatch,
  normalizeNewlines,
  parseAgentSectionMarkdown,
  normalizeOutlineWordControlSnapshot,
  normalizeReferenceDocumentIds,
  normalizeTableRequirement,
  pruneContentGenerationPlans,
  resolveKnowledgeContents,
  resolveSelectedFactsText,
  splitOriginalPlanSegments,
  stripRepeatedChapterTitle,
  updateOutlineItemContent,
  validateConsistencyAuditResponse,
  validateConsistencyRepairResponse,
  extractContentTableBlocks,
  createTableCleanupBatches,
  buildTableCleanupMessages,
  clearContentPlanTable,
  countRetainedTablePlans,
  normalizeTableCleanupResponse,
  validateTableCleanupResponse,
  containsContentTable,
  isStoredContentPlanReusableForTableRequirement,
  maxTablesForRequirement,
  pickDistributedTableTargets,
  validateContentPlan,
  validateOriginalRestoreAssignments,
  validateOriginalCoverageAuditResponse,
  validateContentExpansionPatch,
  countContentWords,
  collectLeafContexts,
  applyConsistencyRepairPatches,
  applyContentExpansionPatch,
  singleLine,
  type ChatMessage,
  type OriginalSegment,
  type OriginalCoverageConflictEvidence,
} from '../utils/contentGenerationHelpers';
import { applyMirrorToneRewrite, normalizeMirrorTextForCarry } from '../utils/mirrorProcurement';
import { applySubjectReplacement, normalizeSubjectReplacements } from '../utils/subjectReplacement';
import { generateBusinessTableContent, type BusinessTableContext } from '../../technical-plan/businessTables';
import { buildFrameworkPlan, resolveCategoryDeclaration, type FrameworkPlanTask } from './index';
import { calculateOriginalPlanRestoration } from '../../technical-plan/originalPlanRestoration';
import { createMaterialCatalog } from '../../technical-plan/materialCatalog';
import { createWorkspacePaths } from '../../document/paths';
import { runIllustrationStage } from '../../illustration/stage';
import { parseHtmlImageTypes } from '../../illustration/plan';
import { resolveImageLayoutOptions } from '../../illustration/imageLayout';
import { buildDocxResult } from '../../export/docxBuilder';
import { measureDocxLayoutGaps, type LayoutGap } from '../../export/layoutGaps';
import {
  buildLayoutFactsRequirement,
  generateLayoutSupplement,
  insertMarkdownSupplement,
  locateMarkdownFigure,
} from '../utils/layoutSupplement';

interface V2Store {
  loadTechnicalPlan(): Promise<Record<string, any>>;
  updateTechnicalPlan(partial: Record<string, unknown>): Promise<Record<string, any>>;
  readOriginalPlanMarkdown?(): Promise<string>;
  readAppendixSpecs?(): Promise<Record<string, any>>;
}

function pauseError(): Error {
  return createContentGenerationPausedError();
}

function normalizeBidderName(value: unknown): string {
  return String(value || '').trim();
}

/** 判断是否选择/记录为 v2（选项或运行时标记）。 */
export function isContentFrameworkV2Selected(plan: Record<string, any>, payload: Record<string, any> | undefined): boolean {
  const payloadFlag = String(payload?.contentFramework ?? payload?.content_framework ?? '').trim().toLowerCase();
  const optionFlag = String(plan?.contentGenerationOptions?.contentFramework ?? plan?.contentGenerationOptions?.frameworkVersion ?? '').trim().toLowerCase();
  return payloadFlag === 'v2' || optionFlag === 'v2'
    || (Boolean(payload?.resume) && plan?.contentGenerationRuntime?.frameworkVersion === 'v2');
}

/** 试导出沿用当前导出配置的版式；配置缺失时兼容旧 plan.exportFormat / export_format。 */
export function resolveLayoutExportFormat(
  config: Record<string, any> | null | undefined,
  plan: Record<string, any> | null | undefined,
): Record<string, any> | null {
  for (const candidate of [config?.export_format, plan?.exportFormat, plan?.export_format]) {
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) return candidate as Record<string, any>;
  }
  return null;
}

/** 与桌面一致：仅横向且显式双栏时启用双栏留白分析。 */
export function isTwoColumnLayoutExportFormat(exportFormat: Record<string, any> | null | undefined): boolean {
  const page = exportFormat?.page;
  return Boolean(page && typeof page === 'object' && page.orientation === 'landscape' && page.two_column === true);
}

export async function runContentFrameworkV2(
  ctx: TaskRunnerContext,
  legacy: TaskRunner,
): Promise<void> {
  const store = ctx.workspaceStore as unknown as V2Store;
  const materialCatalog = createMaterialCatalog({ store });
  const ai = ctx.aiService as unknown as DesktopAiService & Record<string, any>;
  const agentService = ctx.agentService as any;
  const updateTask = ctx.updateTask;
  const payload = ctx.payload || {};
  const pauseRequested = () => ctx.taskControl.isPauseRequested();
  const taskCancelSignal = ctx.taskControl.signal;
  const throwIfTaskCancelled = (fallback?: unknown): void => {
    if (!taskCancelSignal?.aborted) return;
    const reason = taskCancelSignal.reason;
    if (reason instanceof Error) throw reason;
    if (fallback instanceof Error) throw fallback;
    const error = new Error('任务已取消') as Error & { code?: string };
    error.code = 'TASK_CANCELLED';
    throw error;
  };
  let plan = await store.loadTechnicalPlan();
  const appendixSpecs: Record<string, any> = typeof store.readAppendixSpecs === 'function'
    ? await store.readAppendixSpecs().catch(() => ({}))
    : {};
  const outlineDataStored: Record<string, any> = plan.outlineData || {};
  if (!outlineDataStored.outline?.length) throw new Error('请先生成目录，再生成正文');
  const outlineLeavesRaw = collectLeafContexts(outlineDataStored.outline);
  const leaves = outlineLeavesRaw.map((entry: any) => ({
    entry,
    item: entry.item,
    id: String(entry.item.id || ''),
    title: String(entry.item.title || '未命名章节'),
    contentMode: String(entry.item.contentMode || entry.item.content_mode || 'ai-generate'),
  }));
  const generationOptions = (payload.generationOptions || payload.generation_options || plan.contentGenerationOptions || {}) as Record<string, any>;
  const tableRequirement = normalizeTableRequirement(generationOptions.tableRequirement ?? generationOptions.table_requirement);
  const consistencyEnabled = Boolean(generationOptions.enableConsistencyAudit ?? generationOptions.enable_consistency_audit ?? true);
  const consistencyRepairMode = String(generationOptions.consistencyRepairMode ?? generationOptions.consistency_repair_mode ?? 'normal');
  const wordControl = normalizeOutlineWordControlSnapshot(plan.outlineWordControlSnapshot);
  const resume = Boolean(payload.resume);
  const regenerate = !resume && Boolean(payload.regenerate);
  const isExpansionWorkflow = plan.workflowKind === 'existing-plan-expansion';
  const enableOriginalPlanCoverageAudit = isExpansionWorkflow && Boolean(
    generationOptions.enableOriginalPlanCoverageAudit ?? generationOptions.enable_original_plan_coverage_audit ?? false,
  );
  const originalPlanCoverageRepairMode = isExpansionWorkflow
    ? normalizeOriginalPlanCoverageRepairMode(generationOptions.originalPlanCoverageRepairMode ?? generationOptions.original_plan_coverage_repair_mode)
    : 'agent';

  const fallbackReason = (() => {
    if (payload.targetItemId || payload.target_item_id) return '小节局部重生成仍由旧 runner 承载';
    if (payload.retryContentCorrection || payload.retryFailureSections || payload.retryFailedSections || payload.rerunIllustrations) return '局部重试/仅重新配图仍由旧 runner 承载';
    if (resume && plan.contentGenerationRuntime?.frameworkVersion !== 'v2') return '该暂停任务由旧 runner 创建，继续使用旧 runner';
    if (consistencyEnabled && consistencyRepairMode === 'agent') return '一致性 Agent 修复仍由旧 runner 承载';
    if (wordControl.enabled && (wordControl.minimumWords > 0 || wordControl.maximumWords > 0 || wordControl.sectionWords > 0)) return '目录字数控制仍由旧 runner 承载';
    if (outlineLeavesRaw.some(({ item }: any) => item.isMirror === true)) return '镜像采购需求叶子仍由旧 runner 承载';
    return '';
  })();
  if (fallbackReason) {
    await updateTask({ status: 'running', logs: [`正文框架 v2 预检回退旧流程：${fallbackReason}`] }, true).catch(() => undefined);
    return legacy(ctx);
  }

  let originalPlanMarkdown = '';
  let originalPlanSegments: OriginalSegment[] = [];
  if (isExpansionWorkflow) {
    if (!plan.originalPlanFile) throw new Error('请先上传原方案，再生成正文');
    if (!store.readOriginalPlanMarkdown) throw new Error('原方案读取服务尚未初始化');
    originalPlanMarkdown = await store.readOriginalPlanMarkdown();
    if (!String(originalPlanMarkdown || '').trim()) throw new Error('请先上传原方案，再生成正文');
    originalPlanSegments = splitOriginalPlanSegments(originalPlanMarkdown);
    if (!originalPlanSegments.length) throw new Error('原方案正文为空，无法执行已有方案扩写');
  }
  const originalPlanSegmentById = new Map(originalPlanSegments.map((segment) => [segment.id, segment]));
  let originalCoverageConflicts: OriginalCoverageConflictEvidence[] = [];

  const projectRow = await ctx.prisma.project.findUnique({
    where: { id: ctx.projectId },
    select: { ownerId: true, subjectReplacements: true, bidderName: true },
  });
  const bidderName = normalizeBidderName(projectRow?.bidderName);
  const subjectReplacements = normalizeSubjectReplacements(projectRow?.subjectReplacements);
  const referenceDocumentIds = normalizeReferenceDocumentIds(plan as Record<string, unknown>);
  const globalFacts = Array.isArray(plan.globalFacts) ? plan.globalFacts : [];
  const globalFactsText = formatGlobalFactsForPrompt(globalFacts);
  if (!globalFactsText || plan.globalFactsTask?.status !== 'success') {
    throw new Error('请先完成全局事实设定，再生成正文');
  }
  const allowedFactTitles = new Set(globalFacts.map((group: any) => singleLine(group?.title)).filter(Boolean)) as Set<string>;
  const globalFactTitlesText = formatGlobalFactTitlesForPrompt(globalFacts);
  const bidAnalysisFactsText = formatBidAnalysisFactsForPrompt(plan as Record<string, unknown>);
  const projectOverview = String(outlineDataStored.project_overview || plan.projectOverview || '');
  const regenerateRequirement = resume ? String(plan.contentGenerationRuntime?.regenerate_requirement || '') : String(payload.requirement || '').trim();
  const contentConcurrency = Math.max(1, Math.min(16, Number((ai.getConfig?.() || {}).concurrency_limit) || 4));
  void contentConcurrency;

  let outlineData: Record<string, any> = regenerate
    ? { ...outlineDataStored, outline: updateAllOutlineContent(outlineDataStored.outline, '') }
    : outlineDataStored;
  const leavesAfterReset = collectLeafContexts(outlineData.outline).map((entry: any) => ({
    entry, item: entry.item, id: String(entry.item.id || ''), title: String(entry.item.title || '未命名章节'),
    contentMode: String(entry.item.contentMode || entry.item.content_mode || 'ai-generate'),
  }));
  const leafContextsAfterReset = collectLeafContexts(outlineData.outline);
  const leafById = new Map(leavesAfterReset.map((leaf: any) => [leaf.id, leaf]));
  const sections: Record<string, any> = regenerate ? {} : { ...(plan.contentGenerationSections || {}) };
  let storedPlans: Record<string, any> = pruneContentGenerationPlans(regenerate ? {} : (plan.contentGenerationPlans || {}), leafContextsAfterReset as any);
  let runtime: Record<string, any> = {
    ...((plan.contentGenerationRuntime as Record<string, any>) || {}),
    frameworkVersion: 'v2',
    regenerate_requirement: regenerateRequirement,
    layout_supplemented_figures: resume && Array.isArray(plan.contentGenerationRuntime?.layout_supplemented_figures)
      ? plan.contentGenerationRuntime.layout_supplemented_figures
      : [],
    touched_item_ids: [],
    updated_at: new Date().toISOString(),
  };
  const storedOriginalMaterial = (leafId: string) =>
    normalizeOriginalMaterial((storedPlans[leafId] as any)?.plan?.original_material);
  const originalStateFor = (leaf: any) => {
    const originalMaterial = storedOriginalMaterial(leaf.id);
    const sourceSegments = originalMaterial.source_ids
      .map((sourceId) => originalPlanSegmentById.get(sourceId))
      .filter((segment): segment is OriginalSegment => Boolean(segment));
    const allSourcesValid = Boolean(originalMaterial.source_ids.length)
      && sourceSegments.length === originalMaterial.source_ids.length;
    const content = String(sections[leaf.id]?.content || leaf.item?.content || '');
    const hasContent = Boolean(content.trim());
    const validRestored = Boolean(originalMaterial.restored && allSourcesValid && hasContent);
    return {
      originalMaterial,
      sourceSegments,
      allSourcesValid,
      content,
      hasContent,
      validRestored,
      needsRestoreRepair: Boolean(originalMaterial.restored && !validRestored),
      canRebuildRestoredContent: Boolean(originalMaterial.restored && allSourcesValid && !hasContent),
      needsOptimization: Boolean(validRestored && !originalMaterial.optimized),
    };
  };
  const buildOriginalMaterialFromSegments = (segments: OriginalSegment[], previous: Record<string, any> = {}) => {
    const restoredContent = segments.map((segment) => segment.content).join('\n\n').trim();
    return normalizeOriginalMaterial({
      restored: true,
      optimized: false,
      source_ids: segments.map((segment) => segment.id),
      source_titles: segments.map((segment) => segment.title_path?.join(' > ') || segment.id),
      source_hashes: segments.map((segment) => segment.hash),
      restored_chars: restoredContent.length,
      restored_at: previous.restored_at || new Date().toISOString(),
    });
  };
  const restoreAwareLeaves = leavesAfterReset.filter((leaf: any) =>
    resolveCategoryDeclaration(leaf.contentMode).flowFlags.needsRestoredDraft);
  const hasRestoredDrafts = Boolean(
    isExpansionWorkflow
    && originalPlanSegments.length
    && restoreAwareLeaves.length
    && restoreAwareLeaves.every((leaf: any) => originalStateFor(leaf).validRestored),
  );
  let logs: string[] = [resume ? `继续 v2 正文生成任务（${leavesAfterReset.length} 小节）。` : `v2 正文生成：${leavesAfterReset.length} 个小节。`];
  if (isExpansionWorkflow) {
    logs = [
      ...logs,
      `已有方案扩写模式：已读取原方案并拆分为 ${originalPlanSegments.length} 个原文段。`,
      enableOriginalPlanCoverageAudit
        ? `原方案覆盖审计已启用：${originalPlanCoverageRepairMode === 'agent' ? 'Agent 修复' : '普通修复'}。`
        : '原方案覆盖审计未启用。',
    ];
  }
  const appendixLeaves = leavesAfterReset.filter((leaf: any) => leaf.contentMode === 'engineering-appendix');
  if (appendixLeaves.length) {
    const appendixSpecCount = appendixLeaves.filter((leaf: any) => Boolean(appendixSpecs[leaf.id])).length;
    logs = [...logs, `工程附表原表规格已加载：${appendixSpecCount}/${appendixLeaves.length} 个节点。`];
  }
  const targets = new Set<string>(leavesAfterReset.filter((leaf: any) => {
    const section = sections[leaf.id];
    const content = section?.content || leaf.item?.content || '';
    const originalState = originalStateFor(leaf);
    return regenerate || !section || section.status !== 'success' || !String(content || '').trim()
      || originalState.needsOptimization || originalState.needsRestoreRepair;
  }).map((leaf: any) => leaf.id));
  const stats: Record<string, any> = {
    content: {
      phase: 'planning', planning_total: 0, planning_completed: 0,
      generation_total: targets.size, generation_completed: 0, current_words: 0,
      framework: { version: 2, engine: 'web-adapter' },
    },
  };
  const refreshOriginalPlanRestorationStats = () => {
    if (!isExpansionWorkflow || !originalPlanMarkdown || !originalPlanSegments.length) return;
    try {
      stats.content.original_restoration = calculateOriginalPlanRestoration({
        originalMarkdown: originalPlanMarkdown,
        sourceHash: String(plan.originalPlanFile?.contentHash || ''),
        segments: originalPlanSegments,
        plans: storedPlans,
        nodeIds: leavesAfterReset.map((leaf: any) => leaf.id).filter(Boolean),
      });
    } catch {
      // 统计失败不影响正文生成主流程。
    }
  };
  refreshOriginalPlanRestorationStats();
  let planTasks: FrameworkPlanTask[] = buildFrameworkPlan(
    leavesAfterReset.map((leaf: any) => ({ id: leaf.id, title: leaf.title, contentMode: leaf.contentMode })),
    {
      mode: 'normal',
      hasOriginalPlan: isExpansionWorkflow && Boolean(plan.originalPlanFile),
      hasRestoredDrafts,
      hasBidTemplate: false,
      tableRequirement,
      enableConsistencyAudit: consistencyEnabled,
      enableOriginalPlanCoverageAudit,
      layoutCheck: true,
    },
  );
  if (planTasks.some((task) => task.executorType === 'legacy-only')) {
    await updateTask({ status: 'running', logs: ['正文框架 v2 预检回退旧流程：存在需旧 runner 执行的任务'] }, true).catch(() => undefined);
    return legacy(ctx);
  }

  const knowledgeItems = loadContentKnowledgeItems((ctx as any).knowledgeBaseService, referenceDocumentIds, (message: string) => {
    logs = [...logs, message];
  });
  const knowledgeContentMap = loadContentKnowledgeContentMap((ctx as any).knowledgeBaseService, referenceDocumentIds, (message: string) => {
    logs = [...logs, message];
  });
  const allowedKnowledgeItemIds = new Set<string>(knowledgeItems.map((item: any) => String(item.id || '')));
  const maxTables = maxTablesForRequirement(tableRequirement, leavesAfterReset.length);
  const retainedTableCount = maxTables === null ? 0 : countRetainedTablePlans(storedPlans, targets);
  const maxTablesForRun = maxTables === null ? null : Math.max(0, maxTables - retainedTableCount);
  if (tableRequirement === 'light' || tableRequirement === 'moderate') {
    logs = [...logs, `表格需求：${tableRequirement === 'light' ? '少量' : '适中'}，全文最多 ${maxTables ?? 0} 个表格，已有 ${retainedTableCount} 个，本轮最多新增 ${maxTablesForRun ?? 0} 个。`];
  }
  const contentPlans = new Map<string, any>();
  for (const [id, stored] of Object.entries(storedPlans)) {
    if ((stored as any)?.plan && isStoredContentPlanReusableForTableRequirement(stored as any, tableRequirement)) {
      contentPlans.set(id, normalizeContentPlan((stored as any).plan, allowedKnowledgeItemIds, allowedFactTitles));
    }
  }

  const persist = async (extra: Record<string, unknown> = {}) => {
    plan = await store.updateTechnicalPlan({
      outlineData,
      contentGenerationSections: sections,
      contentGenerationPlans: storedPlans,
      contentGenerationRuntime: runtime,
      ...extra,
    });
  };
  const updateProgress = async (status = 'running') => {
    const done = leavesAfterReset.filter((leaf: any) => sections[leaf.id]?.status === 'success').length;
    stats.content.generation_completed = done;
    stats.content.current_words = leavesAfterReset.reduce((sum: number, leaf: any) => sum + countContentWords(sections[leaf.id]?.content || ''), 0);
    stats.content.phase = stats.content.phase || 'generating';
    runtime = { ...runtime, phase: stats.content.phase, updated_at: new Date().toISOString() };
    await updateTask({
      status, progress: Math.round((done / Math.max(1, leavesAfterReset.length)) * 100), logs, stats,
    }, plan as unknown as boolean);
  };
  const pauseIfRequested = async (message = '正文生成已暂停，可导出当前已完成内容，稍后继续。'): Promise<void> => {
    throwIfTaskCancelled();
    if (!pauseRequested()) return;
    logs = [...logs, message];
    await persist();
    await updateTask({ status: 'paused', logs, stats, pause_requested: false }, plan as unknown as boolean);
    throw pauseError();
  };
  const saveSection = async (leaf: any, content: string, status: 'idle' | 'success' | 'error', error?: string) => {
    const next = {
      id: leaf.id, title: leaf.title, status, content,
      ...(error ? { error } : {}), updated_at: new Date().toISOString(),
    };
    sections[leaf.id] = next;
    outlineData = { ...outlineData, outline: updateOutlineItemContent(outlineData.outline || [], leaf.id, content) };
    runtime = {
      ...runtime,
      section_words: { ...(runtime.section_words || {}), [leaf.id]: countContentWords(content) },
      content_revision: runtime.content_revision || `${Date.now()}-${leaf.id}`,
      updated_at: new Date().toISOString(),
    };
    await persist();
    await updateProgress('running');
  };

  async function restoreOriginalMaterialsIfNeeded(restoreTask: FrameworkPlanTask): Promise<void> {
    if (!isExpansionWorkflow || !originalPlanSegments.length) return;
    const targetNodeIds = new Set(restoreTask.targetNodeIds);
    const scopedLeaves = leavesAfterReset.filter((leaf: any) => targets.has(leaf.id) && targetNodeIds.has(leaf.id));
    if (!scopedLeaves.length) {
      logs = [...logs, '原方案还原：没有待还原的正文小节。'];
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      return;
    }
    const targetStates = scopedLeaves.map((leaf: any) => ({ leaf, state: originalStateFor(leaf) }));
    const rebuildTargets = targetStates.filter(({ state }: any) => state.canRebuildRestoredContent);
    const restoreTargets = targetStates.filter(({ state }: any) => !state.validRestored && !state.canRebuildRestoredContent);
    if (!rebuildTargets.length && !restoreTargets.length) {
      logs = [...logs, '原方案还原：当前待生成小节均已完成还原，跳过还原阶段。'];
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      return;
    }

    stats.content.phase = 'restoring';
    runtime = { ...runtime, phase: 'restoring', updated_at: new Date().toISOString() };
    logs = [...logs, `开始原方案还原：${originalPlanSegments.length} 个原文段，${restoreTargets.length} 个候选叶子小节，${rebuildTargets.length} 个小节可直接重建原文。`];
    await persist();
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    await pauseIfRequested('正文生成已在原方案还原阶段暂停，可导出当前已完成内容，稍后继续。');

    const assignedSourceIds = new Set<string>();
    let restoredCount = 0;
    const saveRestoredSection = async (leaf: any, segments: OriginalSegment[], previous: Record<string, any> = {}): Promise<void> => {
      const restoredContent = segments.map((segment) => segment.content).join('\n\n').trim();
      const normalized = applySubjectReplacement(normalizeLeafContentForSave(restoredContent, leaf.item), subjectReplacements);
      const basePlan = contentPlans.get(leaf.id)
        || normalizeContentPlan((storedPlans[leaf.id] as any)?.plan, allowedKnowledgeItemIds, allowedFactTitles);
      const nextPlan = {
        ...basePlan,
        original_material: buildOriginalMaterialFromSegments(segments, previous),
      };
      contentPlans.set(leaf.id, nextPlan);
      storedPlans = pruneContentGenerationPlans({
        ...storedPlans,
        [leaf.id]: createStoredContentPlan(nextPlan, tableRequirement),
      }, leafContextsAfterReset as any);
      await saveSection(leaf, normalized, 'idle');
      restoredCount += 1;
    };

    for (const { leaf, state } of rebuildTargets) {
      const segments = state.sourceSegments;
      segments.forEach((segment: OriginalSegment) => assignedSourceIds.add(segment.id));
      await saveRestoredSection(leaf, segments, state.originalMaterial);
    }
    refreshOriginalPlanRestorationStats();
    await pauseIfRequested('正文生成已在原方案还原阶段暂停，可导出当前已完成内容，稍后继续。');

    if ((restoreTargets as any[]).length) {
      const restoreContexts = (restoreTargets as any[]).map(({ leaf }) => leaf.entry);
      const allowedNodeIds = new Set((restoreTargets as any[]).map(({ leaf }) => leaf.id).filter(Boolean));
      const allowedSourceIds = new Set(originalPlanSegments.map((segment) => segment.id));
      const restoreMessages = buildOriginalMaterialRestoreMessages({
        targets: restoreContexts,
        originalSegments: originalPlanSegments,
        projectOverview,
        bidAnalysisFactsText,
        globalFactTitlesText,
      });
      const result = await ai.collectJsonResponse({
        messages: restoreMessages,
        signal: taskCancelSignal,
        temperature: 0.1,
        logTitle: '原方案正文还原映射',
        progressLabel: '原方案还原',
        failureMessage: '模型返回的原方案还原映射格式无效',
        normalizer: (value: unknown) => normalizeOriginalRestoreAssignments(value, { allowedNodeIds, allowedSourceIds }),
        validator: validateOriginalRestoreAssignments,
        repairMessagesBuilder: (context: any) => buildOriginalRestoreRepairMessages(context, restoreContexts, originalPlanSegments),
        progressCallback: async (message: string) => {
          logs = [...logs, message || '原方案还原映射格式校验失败，正在修复'];
          await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
        },
      }) as any;
      await pauseIfRequested('正文生成已在原方案还原阶段暂停，本次还原映射尚未写回，继续后将重新执行。');
      const targetByNodeId = new Map((restoreTargets as any[]).map(({ leaf }) => [leaf.id, leaf]));
      for (const assignment of result?.assignments || []) {
        const leaf = targetByNodeId.get(assignment.node_id);
        if (!leaf) continue;
        const segments = (assignment.source_ids || [])
          .map((sourceId: string) => originalPlanSegmentById.get(sourceId))
          .filter((segment: OriginalSegment | undefined): segment is OriginalSegment => Boolean(segment));
        if (!segments.length) continue;
        segments.forEach((segment: OriginalSegment) => assignedSourceIds.add(segment.id));
        await saveRestoredSection(leaf, segments);
      }
    }

    refreshOriginalPlanRestorationStats();
    const unassignedCount = originalPlanSegments.filter((segment) => !assignedSourceIds.has(segment.id)).length;
    logs = [...logs, `原方案还原完成：已还原 ${restoredCount} 个小节，未分配原文段 ${unassignedCount} 个。`];
    const restoration = stats.content.original_restoration;
    if (restoration && typeof restoration.rate === 'number') {
      logs = [...logs, `原方案还原率：${restoration.rate.toFixed(1)}%。`];
    }
    stats.content.phase = 'generating';
    runtime = { ...runtime, phase: 'generating', updated_at: new Date().toISOString() };
    await persist();
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
  }

  try {
    // 初始持久化：frameworkVersion=v2 供重启/暂停识别。
    await persist();
    await updateTask({ status: 'running', progress: 0, logs, stats }, plan as unknown as boolean);

    // ---- 计划：AI 类分类任务需要正文编排（模板填写模式沿用 AI 正文生成口径） ----
    const aiLeafIds = new Set(planTasks.filter((task) => ['ai', 'template-fill'].includes(task.executorType)).flatMap((task) => task.targetNodeIds));
    const targetsToGenerate = leavesAfterReset.filter((leaf: any) => targets.has(leaf.id));
    const planningTargets = targetsToGenerate.filter((leaf: any) => aiLeafIds.has(leaf.id));
    stats.content.phase = 'planning';
    stats.content.planning_total = planningTargets.length;
    stats.content.planning_completed = 0;
    runtime = { ...runtime, phase: 'planning' };
    await persist();
    await updateTask({ status: 'running', progress: 0, logs, stats }, plan as unknown as boolean);

    for (const leaf of planningTargets) {
      await pauseIfRequested();
      if (contentPlans.has(leaf.id)) {
        stats.content.planning_completed += 1;
        continue;
      }
      const { item, parentChapters, siblingChapters } = leaf.entry;
      const previousOriginalMaterial = storedOriginalMaterial(leaf.id);
      let contentPlan: any;
      try {
        contentPlan = await ai.collectJsonResponse({
          messages: buildChapterContentPlanMessages({
            chapter: item, parentChapters, siblingChapters, projectOverview, bidAnalysisFactsText,
            globalFactTitlesText, regenerateRequirement, tableRequirement, maxTables,
            tableTotalSections: leavesAfterReset.length, knowledgeItems,
          }),
          signal: taskCancelSignal,
          temperature: 0.2,
          logTitle: `正文编排-${leaf.id}-${leaf.title}`,
          progressLabel: '正文编排决策',
          failureMessage: '模型返回的正文编排决策格式无效',
          normalizer: (value: any) => normalizeContentPlan(value, allowedKnowledgeItemIds, allowedFactTitles),
          validator: validateContentPlan,
        });
      } catch (error: any) {
        throwIfTaskCancelled(error);
        if (isPauseLikeError(error)) throw error;
        contentPlan = normalizeContentPlan({}, allowedKnowledgeItemIds, allowedFactTitles);
        logs = [...logs, `编排失败：${leaf.id} ${leaf.title}，${error?.message || '模型返回无效'}，按纯正文生成。`];
      }
      if (previousOriginalMaterial.restored) {
        contentPlan = { ...contentPlan, original_material: previousOriginalMaterial };
      }
      contentPlans.set(leaf.id, contentPlan);
      storedPlans = pruneContentGenerationPlans({
        ...storedPlans,
        [leaf.id]: createStoredContentPlan(contentPlan, tableRequirement),
      }, leafContextsAfterReset as any);
      stats.content.planning_completed += 1;
      runtime = { ...runtime, phase: 'planning', updated_at: new Date().toISOString() };
      await persist();
      await updateTask({ status: 'running', progress: 0, logs, stats }, plan as unknown as boolean);
    }

    // 表格需求为 light/moderate 时按全局上限择优：保留已完成小节的历史表格，剩余名额均匀分布到本轮候选小节。
    const tableCandidates = planningTargets.filter((leaf: any) => Boolean(contentPlans.get(leaf.id)?.table?.needed));
    const selectedTableIds = maxTablesForRun === null
      ? new Set(tableCandidates.map((leaf: any) => leaf.id))
      : pickDistributedTableTargets(tableCandidates.map((leaf: any) => leaf.entry), maxTablesForRun);
    if (maxTablesForRun !== null) {
      for (const leaf of tableCandidates) {
        if (selectedTableIds.has(leaf.id)) continue;
        const planWithoutTable = clearContentPlanTable(contentPlans.get(leaf.id));
        contentPlans.set(leaf.id, planWithoutTable);
        storedPlans = pruneContentGenerationPlans({
          ...storedPlans,
          [leaf.id]: createStoredContentPlan(planWithoutTable, tableRequirement),
        }, leafContextsAfterReset as any);
      }
    }
    logs = [...logs, `整体编排完成：表格候选 ${tableCandidates.length} 个，${maxTablesForRun === null ? '保持现有编排' : `入选 ${selectedTableIds.size} 个`}。`];
    await persist();
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    await pauseIfRequested('正文生成已在正文编排后暂停，可导出当前已完成内容，稍后继续。');
    const restoreTask = planTasks.find((task) => task.executorType === 'web-restore');
    if (restoreTask) {
      await restoreOriginalMaterialsIfNeeded(restoreTask);
      await pauseIfRequested('正文生成已在原方案还原阶段暂停，可导出当前已完成内容，稍后继续。');
    }

    // ---- 分类任务执行（按框架计划拓扑顺序） ----
    stats.content.phase = 'generating';
    runtime = { ...runtime, phase: 'generating' };
    await persist();
    for (const task of planTasks.filter((item) => item.kind === 'category')) {
      await pauseIfRequested();
      if (!['ai', 'template-fill', 'business-table'].includes(task.executorType)) {
        logs = [...logs, `v2 跳过分类任务 ${task.taskId}（执行器 ${task.executorType} 由导出阶段承担）。`];
        continue;
      }
      if (task.executorType === 'business-table') {
        const tableContext = buildBusinessTableContext(plan, outlineData);
        for (const nodeId of task.targetNodeIds) {
          if (!targets.has(nodeId)) continue;
          const leaf = leafById.get(nodeId);
          if (!leaf) continue;
          await pauseIfRequested();
          const section = sections[nodeId];
          if (!regenerate && section?.status === 'success' && String(section.content || '').trim()) continue;
          try {
            const content = await generateBusinessTableContent({
              leaf: { id: leaf.id, title: leaf.title, contentMode: leaf.contentMode, ...(leaf.item.description ? { description: String(leaf.item.description) } : {}) },
              context: tableContext,
            }, (request) => ai.chat({
              ...request,
              signal: taskCancelSignal,
              logTitle: `${request.logTitle || '商务表格生成'}-${leaf.id}`,
            }));
            const normalized = applySubjectReplacement(content, subjectReplacements);
            await saveSection(leaf, normalized, 'success');
            logs = [...logs, `商务表格已生成：${leaf.id} ${leaf.title}（${leaf.contentMode}）`];
          } catch (error: any) {
            throwIfTaskCancelled(error);
            if (isPauseLikeError(error)) throw error;
            const message = error?.message || '商务表格生成失败';
            await saveSection(leaf, String(sections[nodeId]?.content || ''), 'error', message);
            logs = [...logs, `商务表格生成失败：${leaf.id} ${leaf.title}，${message}`];
          }
        }
        continue;
      }
      for (const nodeId of task.targetNodeIds) {
        if (!targets.has(nodeId)) continue;
        const leaf = leafById.get(nodeId);
        if (!leaf) continue;
        await pauseIfRequested();
        const item = leaf.item;
        if (item?.isMirror === true) {
          const source = String(item.mirrorSourceText || '');
          if (!source.trim()) {
            await saveSection(leaf, '', 'error', '镜像章节缺少招标原文');
            continue;
          }
          const carried = applyMirrorToneRewrite(normalizeMirrorTextForCarry(source));
          const content = stripRepeatedChapterTitle(normalizeGeneratedMarkdown(carried), item);
          await saveSection(leaf, applySubjectReplacement(content, subjectReplacements), 'success');
          continue;
        }
        const contentPlan = contentPlans.get(nodeId)
          || normalizeContentPlan((storedPlans[nodeId] as any)?.plan, allowedKnowledgeItemIds, allowedFactTitles);
        const originalState = originalStateFor(leaf);
        const needsRestoredOptimization = originalState.needsOptimization;
        const previousContent = String(sections[nodeId]?.content || item.content || '');
        const messageContext = {
          chapter: item,
          projectOverview,
          selectedFactsText: resolveSelectedFactsText(contentPlan, globalFacts),
          regenerateRequirement,
          contentPlan,
          knowledgeContents: resolveKnowledgeContents(contentPlan.knowledge?.item_ids, knowledgeContentMap),
          appendixSpec: leaf.contentMode === 'engineering-appendix' ? appendixSpecs[nodeId] : undefined,
          bidderName,
          wordControl: undefined,
          generationTarget: 0,
        };
        const messages: ChatMessage[] = needsRestoredOptimization
          ? buildRestoredChapterContentMessages({ ...messageContext, restoredContent: previousContent })
          : buildChapterContentMessages(messageContext);
        try {
          const generated = await ai.chat({
            messages,
            signal: taskCancelSignal,
            temperature: 0.7,
            logTitle: `${needsRestoredOptimization ? '原方案优化扩写' : '正文生成'}-${leaf.id}-${leaf.title}`,
          });
          const content = stripRepeatedChapterTitle(normalizeGeneratedMarkdown(generated), item);
          const replaced = applySubjectReplacement(content, subjectReplacements);
          if (needsRestoredOptimization) {
            const optimizedPlan = {
              ...contentPlan,
              original_material: normalizeOriginalMaterial({
                ...originalState.originalMaterial,
                optimized: true,
                optimized_at: new Date().toISOString(),
              }),
            };
            contentPlans.set(nodeId, optimizedPlan);
            storedPlans = pruneContentGenerationPlans({
              ...storedPlans,
              [nodeId]: createStoredContentPlan(optimizedPlan, tableRequirement),
            }, leafContextsAfterReset as any);
          }
          await saveSection(leaf, replaced, 'success');
          logs = [...logs, needsRestoredOptimization
            ? `原方案优化扩写完成：${leaf.id} ${leaf.title}`
            : `生成完成：${leaf.id} ${leaf.title}`];
        } catch (error: any) {
          throwIfTaskCancelled(error);
          if (isPauseLikeError(error)) throw error;
          const message = error?.message || '正文生成失败';
          await saveSection(leaf, String(sections[nodeId]?.content || ''), 'error', message);
          logs = [...logs, `生成失败：${leaf.id} ${leaf.title}，${message}`];
        }
      }
    }

    // ---- 固定流程（按计划顺序；restore 已在分类任务前执行） ----
    // 配图通常在所有固定流程之后执行；仅当启用格式自检时提前到自检前，确保留白检测能映射到图片块。
    let illustrationsDone = false;
    for (const task of planTasks.filter((item) => item.kind === 'flow')) {
      await pauseIfRequested();
      if (task.executorType === 'web-layout' && !illustrationsDone) {
        await runIllustrationsIfEnabled();
        illustrationsDone = true;
      }
      if (task.executorType === 'web-restore') {
        continue;
      } else if (task.executorType === 'web-original-coverage') {
        await runOriginalCoverageAudit();
      } else if (task.executorType === 'web-consistency') {
        await runConsistencyAudit();
      } else if (task.executorType === 'web-layout') {
        await runLayoutCheck();
      } else if (task.executorType === 'web-table-cleanup') {
        await runTableCleanup(task.targetNodeIds);
      } else {
        logs = [...logs, `v2 固定流程 ${task.taskId}（${task.label}）由 Web 导出/后续流程承担，本阶段跳过。`];
        await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      }
    }

    // ---- 配图（与旧 runner 同一 stage；默认沿用生成选项） ----
    if (!illustrationsDone) await runIllustrationsIfEnabled();

    const failedCount = leavesAfterReset.filter((leaf: any) => sections[leaf.id]?.status === 'error').length;
    stats.content.phase = 'done';
    const done = leavesAfterReset.filter((leaf: any) => sections[leaf.id]?.status === 'success').length;
    stats.content.generation_completed = done;
    stats.content.current_words = leavesAfterReset.reduce((sum: number, leaf: any) => sum + countContentWords(sections[leaf.id]?.content || ''), 0);
    refreshOriginalPlanRestorationStats();
    logs = [...logs, failedCount ? `v2 正文生成完成，${failedCount} 个小节失败。` : 'v2 正文生成完成。'];
    const finalStatus = failedCount ? 'error' : 'success';
    const finalTask = await updateTask({
      status: finalStatus,
      progress: finalStatus === 'success' ? 100 : Math.round((done / Math.max(1, leavesAfterReset.length)) * 100),
      logs, stats, pause_requested: false,
      ...(failedCount ? { error: `${failedCount} 个小节生成失败` } : {}),
    });
    runtime = { ...runtime, phase: 'done', updated_at: new Date().toISOString() };
    await store.updateTechnicalPlan({
      outlineData,
      contentGenerationSections: sections,
      contentGenerationPlans: storedPlans,
      contentGenerationRuntime: undefined,
      contentGenerationTask: finalTask,
    });
  } catch (error: any) {
    if (isAiQueueScopePausedError(error) || isPauseLikeError(error)) {
      // 已在前置 pause 写入 paused；队列暂停时也保持 runtime 以便继续 v2。
      return;
    }
    await updateTask({ status: 'error', error: error?.message || '正文生成失败', logs: [...logs, error?.message || '正文生成失败'], stats }, true);
    throw error;
  }

  // ---- 内部阶段实现 ----
  function collectOriginalCoverageTargets(): any[] {
    return leavesAfterReset
      .map((leaf: any) => {
        const state = originalStateFor(leaf);
        const sources = state.originalMaterial.source_ids
          .map((sourceId: string) => originalPlanSegmentById.get(sourceId))
          .filter((segment: OriginalSegment | undefined): segment is OriginalSegment => Boolean(segment));
        return {
          ...leaf.entry,
          leaf,
          content: String(sections[leaf.id]?.content || leaf.item?.content || ''),
          originalMaterial: state.originalMaterial,
          sources,
          originalState: state,
        };
      })
      .filter((target: any) => sections[target.leaf.id]?.status === 'success'
        && target.originalState.validRestored && !target.originalState.needsOptimization && target.sources.length);
  }

  function buildAgentOriginalCoverageSourcesMarkdown(targets: any[]): string {
    const lines = ['# 原方案覆盖来源段', ''];
    for (const target of targets || []) {
      const id = target.item?.id || 'unknown';
      const title = target.item?.title || '未命名章节';
      lines.push(`## ${id} ${title}`);
      lines.push(`章节路径：${formatChapterPath(target)}`);
      lines.push('需要保留的来源段：');
      lines.push(formatOriginalCoverageSources(target.sources) || '未提供');
      lines.push('');
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function renderAgentTechnicalPlanOutline(items: any[], sectionIndex: Map<string, any>, level = 1, lines: string[] = []): string[] {
    for (const item of items || []) {
      const id = String(item?.id || '').trim();
      const title = singleLine(item?.title || '未命名章节');
      const headingLevel = Math.min(level + 1, 6);
      lines.push(`${'#'.repeat(headingLevel)} ${id ? `${id} ` : ''}${title}`.trim());
      if (item?.children?.length) {
        renderAgentTechnicalPlanOutline(item.children, sectionIndex, level + 1, lines);
        continue;
      }
      const section = sectionIndex.get(id);
      if (!section) continue;
      lines.push(`<!-- yibiao-section-start id="${escapeSectionAttribute(id)}" title="${escapeSectionAttribute(title)}" -->`);
      lines.push(section.originalContent);
      lines.push(`<!-- yibiao-section-end id="${escapeSectionAttribute(id)}" -->`);
    }
    return lines;
  }

  function buildAgentTechnicalPlanMarkdown(sectionIndex: Map<string, any>): string {
    const lines = ['# 技术方案正文', ''];
    renderAgentTechnicalPlanOutline(outlineData.outline || [], sectionIndex, 1, lines);
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  }

  function buildAgentOriginalCoverageRepairPrompt(): string {
    return `请在当前工作目录中完成原方案覆盖修复，让 technical-plan.md 成为程序可继续解析和回写的最终正文文件。

workspace 文件说明：
- original-coverage-sources.md：每个章节对应需要保留的来源段，是判断原方案核心内容是否已保留的依据。
- technical-plan.md：当前技术方案正文，包含章节标题、section id 和 yibiao-section-start / yibiao-section-end 标记。

任务目标：
检查并修复 technical-plan.md，使各章节正文尽量保留 original-coverage-sources.md 中对应来源段的实质内容。

工作方式由你自行决定。可以搜索、分段读取、建立索引、创建草稿或中间文件，并多轮编辑 technical-plan.md；不需要按固定顺序读取文件，也不需要在单次模型输出中完成全部修复。

最终 technical-plan.md 需要满足：
- 保留所有章节编号、章节标题、HTML 注释标记和 section id。
- 保留原章节结构，不新增、删除或重排章节。
- 正文修改范围限定在 yibiao-section-start 和 yibiao-section-end 标记之间。
- 补回来源段中的实质信息、技术路线、服务承诺、设备参数、人员安排、周期、验收、售后、实施方法等内容；不追求逐字一致。
- 如果来源段与当前正文存在明显冲突，可以保留当前正文，后续会由全文一致性审计或人工核对处理。
- 用户可见正文中不出现"原方案""来源段""用户原文"或类似过程性表述。`;
  }

  function validateAgentCoverageSections(parsedSections: Map<string, string>, sectionIndex: Map<string, any>): void {
    for (const id of parsedSections.keys()) {
      if (!sectionIndex.has(id)) throw new Error(`Agent 输出包含未知小节：${id}`);
    }
    for (const [id, section] of sectionIndex.entries()) {
      if (!parsedSections.has(id)) throw new Error(`Agent 输出缺少小节：${id}`);
      const nextContent = String(parsedSections.get(id) || '').trim();
      if (String(section.originalContent || '').trim() && !nextContent) {
        throw new Error(`Agent 输出把非空小节改为空：${id}`);
      }
    }
  }

  async function applyAgentCoverageSections(
    parsedSections: Map<string, string>,
    sectionIndex: Map<string, any>,
  ): Promise<{ changedCount: number; skippedCount: number; changedIds: string[] }> {
    let changedCount = 0;
    let skippedCount = 0;
    const changedIds: string[] = [];
    for (const [id, section] of sectionIndex.entries()) {
      const nextContent = String(parsedSections.get(id) || '').trim();
      const currentContent = String(section.originalContent || '').trim();
      if (normalizeNewlines(nextContent).trim() === normalizeNewlines(currentContent).trim()) {
        skippedCount += 1;
        continue;
      }
      changedCount += 1;
      changedIds.push(id);
      const replaced = applySubjectReplacement(normalizeLeafContentForSave(nextContent, section.item), subjectReplacements);
      await saveSection(section.leaf, replaced, 'success');
    }
    return { changedCount, skippedCount, changedIds };
  }

  function isAgentBusyResult(result: any): boolean {
    return result?.status === 'busy' || result?.skipped === true;
  }

  function normalizeAgentFilePath(value: any): string {
    return String(value || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(\.\/)+/, '').toLowerCase();
  }

  async function runAgentCoverageTaskWithRecoveredOutput(payload: any): Promise<any> {
    const materialFiles = await materialCatalog.collectWorkspaceFiles(['tender.originals']);
    const runPayload = {
      ...payload,
      files: [
        ...materialFiles,
        ...(Array.isArray(payload.files) ? payload.files : []),
      ],
    };
    const outputPath = normalizeAgentFilePath(runPayload.output_file || '');
    const seeded = (Array.isArray(runPayload.files) ? runPayload.files : [])
      .find((file: any) => normalizeAgentFilePath(file?.path) === outputPath);
    try {
      return await agentService.runTask(runPayload);
    } catch (error: any) {
      throwIfTaskCancelled(error);
      if (pauseRequested() || isPauseLikeError(error) || error?.agentValidationFailed) throw error;
      const recoveredOutput = String(error?.agentPartialOutput || '').trim();
      if (!recoveredOutput) throw error;
      if (seeded && normalizeNewlines(recoveredOutput).trim() === normalizeNewlines(seeded.content || '').trim()) throw error;
      return {
        success: true,
        recovered: true,
        task_id: error?.agentTaskId || '',
        title: payload.title || 'Agent 任务',
        output_file: error?.agentOutputFile || payload.output_file || '',
        output_content: recoveredOutput,
        session_id: '',
      };
    }
  }

  async function runAgentOriginalCoverageRepair(auditTargets: any[]): Promise<void> {
    const sectionIndex = new Map<string, any>();
    for (const target of auditTargets || []) {
      const id = String(target.item?.id || '').trim();
      const content = String(target.content || '').trim();
      if (!id || !content) continue;
      sectionIndex.set(id, { ...target, originalContent: content });
    }
    const coverageStats = {
      mode: 'agent',
      audit_total: sectionIndex.size,
      audit_completed: 0,
      issue_count: 0,
      conflict_count: 0,
      repair_total: sectionIndex.size,
      repaired_count: 0,
      failed_count: 0,
      agent_step_total: 5,
      agent_step_completed: 0,
      agent_step_label: '',
    };
    stats.content.original_coverage = coverageStats;
    if (!sectionIndex.size) {
      logs = [...logs, '原方案覆盖 Agent 修复跳过：没有可检查的已还原成功正文小节。'];
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      return;
    }

    stats.content.phase = 'original-auditing';
    runtime = { ...runtime, phase: 'original-auditing', updated_at: new Date().toISOString() };
    logs = [...logs, `开始 Agent 原方案覆盖修复：共 ${sectionIndex.size} 个已还原小节。`];
    await persist();
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);

    const finishAgentCoverage = async () => {
      stats.content.phase = 'generating';
      runtime = { ...runtime, phase: 'generating', updated_at: new Date().toISOString() };
      await persist();
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    };
    const setAgentStep = async (step: number, label: string) => {
      coverageStats.agent_step_completed = Math.max(0, Math.min(5, Number(step) || 0));
      coverageStats.agent_step_label = label || '';
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    };

    await setAgentStep(1, '准备原方案覆盖 Agent 输入文件');
    await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复开始前暂停，本次 Agent 未启动；继续后将重新执行。');
    if (!agentService?.runTask) {
      coverageStats.failed_count = sectionIndex.size;
      coverageStats.agent_step_label = 'Agent 服务尚未初始化';
      logs = [...logs, `原方案覆盖 Agent 修复无法启动：Agent 服务尚未初始化，${sectionIndex.size} 个小节需人工核对。`];
      await finishAgentCoverage();
      return;
    }

    const files = [
      { path: 'original-coverage-sources.md', content: buildAgentOriginalCoverageSourcesMarkdown(auditTargets) },
      { path: 'technical-plan.md', content: buildAgentTechnicalPlanMarkdown(sectionIndex) },
    ];
    const agentAbortController = new AbortController();
    let pauseWatcher: ReturnType<typeof setInterval> | null = null;
    let pauseLogged = false;
    const abortAgentIfPauseRequested = () => {
      if (!pauseRequested()) return;
      if (!pauseLogged) {
        pauseLogged = true;
        logs = [...logs, '已请求暂停原方案覆盖 Agent 修复，正在取消本轮 Agent 任务。'];
        coverageStats.agent_step_completed = 0;
        coverageStats.agent_step_label = '正在取消本轮原方案覆盖 Agent 修复，继续后将重新执行';
        void updateTask({ status: 'running', logs, stats }, plan as unknown as boolean).catch(() => undefined);
      }
      if (!agentAbortController.signal.aborted) {
        agentAbortController.abort(createContentGenerationPausedError());
      }
    };
    pauseWatcher = setInterval(abortAgentIfPauseRequested, 1000);
    const abortAgentIfTaskCancelled = () => {
      if (!taskCancelSignal?.aborted) return;
      if (!agentAbortController.signal.aborted) {
        agentAbortController.abort(taskCancelSignal.reason || new Error('任务已取消'));
      }
    };
    if (taskCancelSignal?.aborted) abortAgentIfTaskCancelled();
    else taskCancelSignal?.addEventListener('abort', abortAgentIfTaskCancelled, { once: true });

    try {
      abortAgentIfPauseRequested();
      await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复开始前暂停，本次 Agent 未启动；继续后将重新执行。');
      await setAgentStep(2, 'Agent 正在检查并补回原方案内容');
      let lastActivityKey = '';
      const agentResult = await runAgentCoverageTaskWithRecoveredOutput({
        title: '原方案覆盖 Agent 修复',
        prompt: buildAgentOriginalCoverageRepairPrompt(),
        output_file: 'technical-plan.md',
        files,
        timeout_ms: 30 * 60 * 1000,
        max_retries: 1,
        signal: agentAbortController.signal,
        validateOutput: (candidate: any) => {
          const markdown = String(candidate?.output_content || '').trim();
          if (!markdown) throw new Error('Agent 未返回修复后的 technical-plan.md');
          const parsedSections = parseAgentSectionMarkdown(markdown);
          validateAgentCoverageSections(parsedSections, sectionIndex);
          return { section_count: parsedSections.size };
        },
        onActivity: (event: any) => {
          const message = String(event?.message || '').trim();
          if (!message || event?.visible === false) return;
          const key = `${event?.stage || ''}:${message}`;
          if (key === lastActivityKey) return;
          lastActivityKey = key;
          logs = [...logs, `Agent 实时进度：${message}`];
          coverageStats.agent_step_label = message;
          void updateTask({ status: 'running', logs, stats }, plan as unknown as boolean).catch(() => undefined);
        },
      });
      if (isAgentBusyResult(agentResult)) {
        logs = [...logs, 'Agent 正在处理其他任务，本轮跳过原方案覆盖 Agent 修复。'];
        coverageStats.agent_step_completed = 0;
        coverageStats.agent_step_label = 'Agent 正忙，已跳过原方案覆盖 Agent 修复';
        await finishAgentCoverage();
        return;
      }
      await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复结果回写前暂停，本次 Agent 输出未回写；继续后将重新执行。');
      if (agentResult?.recovered) {
        logs = [...logs, '原方案覆盖 Agent 输出已从异常恢复的已落盘文件读取。'];
      }
      const repairedMarkdown = String(agentResult?.output_content || '').trim();
      if (!repairedMarkdown) throw new Error('Agent 未返回修复后的 technical-plan.md');
      const parsedSections = parseAgentSectionMarkdown(repairedMarkdown);
      validateAgentCoverageSections(parsedSections, sectionIndex);
      await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复结果回写前暂停，本次 Agent 输出未回写；继续后将重新执行。');
      await setAgentStep(5, '回写 Agent 修改的小节');
      const applyResult = await applyAgentCoverageSections(parsedSections, sectionIndex);
      coverageStats.audit_completed = sectionIndex.size;
      coverageStats.repaired_count = applyResult.changedCount;
      coverageStats.failed_count = 0;
      coverageStats.agent_step_completed = 5;
      coverageStats.agent_step_label = '原方案覆盖 Agent 修复完成';
      logs = [...logs, applyResult.changedCount
        ? `原方案覆盖 Agent 修复完成：已回写 ${applyResult.changedCount} 个小节（${applyResult.changedIds.join('、')}）。`
        : '原方案覆盖 Agent 修复完成：未发现需要回写的小节。'];
      await finishAgentCoverage();
    } catch (error: any) {
      throwIfTaskCancelled(error);
      if (pauseRequested() || isPauseLikeError(error)) {
        coverageStats.agent_step_completed = 0;
        coverageStats.agent_step_label = '原方案覆盖 Agent 修复已暂停，继续后将重新执行';
        logs = [...logs, '原方案覆盖 Agent 修复已暂停：本轮 Agent 已取消并清理，继续后将重新执行。'];
        await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
        await pauseIfRequested('正文生成已在原方案覆盖 Agent 修复阶段暂停，本次 Agent 已取消；继续后将重新执行。');
      }
      coverageStats.failed_count = sectionIndex.size;
      coverageStats.agent_step_label = '原方案覆盖 Agent 修复失败';
      logs = [...logs, `原方案覆盖 Agent 修复失败：${error?.message || '未知错误'}。已保留原正文，${sectionIndex.size} 个小节需人工核对，任务将继续进入后续流程。`];
      await finishAgentCoverage();
    } finally {
      if (pauseWatcher) clearInterval(pauseWatcher);
      taskCancelSignal?.removeEventListener('abort', abortAgentIfTaskCancelled);
    }
  }

  async function runOriginalCoverageAudit(): Promise<void> {
    originalCoverageConflicts = [];
    if (!enableOriginalPlanCoverageAudit) return;
    const auditTargets = collectOriginalCoverageTargets();
    if (originalPlanCoverageRepairMode === 'agent') {
      await runAgentOriginalCoverageRepair(auditTargets);
      return;
    }
    const coverageStats = {
      audit_total: auditTargets.length,
      audit_completed: 0,
      issue_count: 0,
      conflict_count: 0,
      repair_total: 0,
      repaired_count: 0,
      failed_count: 0,
    };
    stats.content.original_coverage = coverageStats;
    if (!auditTargets.length) {
      logs = [...logs, '原方案覆盖审计跳过：没有可审计的已还原成功正文小节。'];
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      return;
    }

    stats.content.phase = 'original-auditing';
    runtime = { ...runtime, phase: 'original-auditing', updated_at: new Date().toISOString() };
    logs = [...logs, `开始原方案覆盖审计：${auditTargets.length} 个已还原小节。`];
    await persist();
    await updateProgress('running');

    const issuesBySectionId = new Map<string, { target: any; coverageItems: any[] }>();
    let issueCount = 0;
    let conflictCount = 0;
    for (const target of auditTargets) {
      await pauseIfRequested();
      const allowedSourceIds = new Set<string>(target.sources.map((segment: OriginalSegment) => segment.id).filter(Boolean));
      try {
        const response: any = await ai.collectJsonResponse({
          messages: buildOriginalCoverageAuditMessages({ target }),
          signal: taskCancelSignal,
          temperature: 0.1,
          logTitle: `原方案覆盖审计-${target.item.id}-${target.item.title || '未命名章节'}`,
          progressLabel: '原方案覆盖审计',
          failureMessage: '模型返回的原方案覆盖审计结果格式无效',
          normalizer: (value: unknown) => normalizeOriginalCoverageAuditResponse(value, {
            allowedSourceIds,
            expectedNodeId: target.item.id,
          }),
          validator: (value: unknown) => validateOriginalCoverageAuditResponse(value, allowedSourceIds),
          repairMessagesBuilder: (contextForRepair: any) => buildOriginalCoverageAuditJsonRepairMessages(contextForRepair, target),
          max_retries: 1,
        });
        const coverageItems = Array.isArray(response?.items) ? response.items : [];
        const repairItems = coverageItems.filter((item: any) => ['partial', 'missing'].includes(item.status));
        const conflictItems = coverageItems.filter((item: any) => item.status === 'conflict');
        for (const conflictItem of conflictItems) {
          const source = target.sources.find((segment: OriginalSegment) => segment.id === conflictItem.source_id);
          if (!source) continue;
          originalCoverageConflicts.push({
            section_id: String(target.item.id || ''),
            section_title: String(target.item.title || ''),
            source_id: String(conflictItem.source_id || ''),
            source_title_path: Array.isArray(source.title_path) ? source.title_path.map((title: unknown) => String(title)) : [],
            source_content: String(source.content || ''),
            missing_points: Array.isArray(conflictItem.missing_points) ? conflictItem.missing_points.map((point: unknown) => String(point)) : [],
            repair_suggestion: String(conflictItem.repair_suggestion || ''),
          });
        }
        if (repairItems.length) {
          issuesBySectionId.set(target.item.id, { target, coverageItems: repairItems });
        }
        issueCount += repairItems.length + conflictItems.length;
        conflictCount += conflictItems.length;
        coverageStats.issue_count = issueCount;
        coverageStats.conflict_count = conflictCount;
        logs = [...logs, `原方案覆盖审计完成：${target.item.id} ${target.item.title || '未命名章节'}，需补写 ${repairItems.length} 段，冲突 ${conflictItems.length} 段。`];
      } catch (error: any) {
        throwIfTaskCancelled(error);
        if (isPauseLikeError(error)) throw error;
        logs = [...logs, `原方案覆盖审计失败：${target.item.id} ${target.item.title || '未命名章节'}，${error?.message || '模型返回无效'}，已跳过该小节。`];
      }
      coverageStats.audit_completed += 1;
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    }

    const repairTargets = Array.from(issuesBySectionId.values());
    coverageStats.repair_total = repairTargets.length;
    coverageStats.issue_count = issueCount;
    coverageStats.conflict_count = conflictCount;
    const conflictHandoff = consistencyEnabled ? '已记录并传给全文一致性审计' : '保留给人工核对';
    logs = [...logs, repairTargets.length
      ? `原方案覆盖审计发现 ${repairTargets.length} 个小节需要补写，开始局部修复。${conflictCount ? `另有 ${conflictCount} 个来源段存在冲突，${conflictHandoff}。` : ''}`
      : `原方案覆盖审计未发现需要自动补写的来源段。${conflictCount ? `发现 ${conflictCount} 个冲突来源段，${conflictHandoff}。` : ''}`];
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);

    for (const { target, coverageItems } of repairTargets) {
      await pauseIfRequested();
      const leaf = target.leaf;
      let currentContent = String(sections[leaf.id]?.content || leaf.item?.content || '');
      let failures: string[] = [];
      let appliedTotal = 0;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        await pauseIfRequested();
        try {
          const patch: any = await ai.collectJsonResponse({
            messages: buildOriginalCoverageRepairMessages({
              target,
              coverageItems,
              currentContent,
              attempt,
              failures,
              tableRequirement,
            } as any),
            signal: taskCancelSignal,
            temperature: 0.2,
            logTitle: `原方案覆盖修复-${leaf.id}-${leaf.title}`,
            progressLabel: '原方案覆盖修复',
            failureMessage: '模型返回的原方案覆盖修复结果格式无效',
            normalizer: normalizeContentExpansionPatch,
            validator: validateContentExpansionPatch,
            repairMessagesBuilder: (contextForRepair: any) => buildContentExpansionRepairMessages(contextForRepair, currentContent),
            max_retries: 1,
          });
          const nextContent = applyContentExpansionPatch(currentContent, patch);
          if (normalizeNewlines(nextContent).trim() === normalizeNewlines(currentContent).trim()) {
            failures = ['补写 patch 应用后正文没有变化'];
          } else {
            currentContent = nextContent;
            appliedTotal += 1;
            const replaced = applySubjectReplacement(normalizeLeafContentForSave(currentContent, leaf.item), subjectReplacements);
            await saveSection(leaf, replaced, 'success');
            coverageStats.repaired_count += 1;
            logs = [...logs, `原方案覆盖修复完成：${leaf.id} ${leaf.title}，应用 ${appliedTotal} 个局部补写。`];
            break;
          }
        } catch (error: any) {
          throwIfTaskCancelled(error);
          if (isPauseLikeError(error)) throw error;
          failures = [error?.message || '模型返回无效'];
        }
        if (attempt === 2) {
          coverageStats.failed_count += 1;
          logs = [...logs, `原方案覆盖修复需人工核对：${leaf.id} ${leaf.title}，${failures.join('；') || '未能应用补写 patch'}。`];
        } else {
          logs = [...logs, `原方案覆盖修复第 ${attempt}/2 次未完成：${leaf.id} ${leaf.title}，${failures.join('；')}。`];
        }
        await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      }
    }

    logs = [...logs, `原方案覆盖审计完成：发现 ${repairTargets.length} 个需补写小节，成功修复 ${coverageStats.repaired_count} 个，${coverageStats.failed_count} 个需人工核对。`];
    stats.content.phase = 'generating';
    runtime = { ...runtime, phase: 'generating', updated_at: new Date().toISOString() };
    await persist();
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
  }

  async function runConsistencyAudit(): Promise<void> {
    if (!consistencyEnabled) return;
    const auditTargets = leavesAfterReset.filter((leaf: any) => sections[leaf.id]?.status === 'success' && String(sections[leaf.id]?.content || '').trim());
    if (!auditTargets.length) {
      logs = [...logs, 'v2 一致性审计跳过：没有成功生成的正文小节。'];
      return;
    }
    if (originalCoverageConflicts.length) {
      stats.content.audit_source_conflict_total = originalCoverageConflicts.length;
      logs = [...logs, `一致性审计将参考原方案覆盖审计来源段冲突 ${originalCoverageConflicts.length} 条。`];
    }
    stats.content.phase = 'auditing';
    const groupLimit = 300000;
    const groups: Array<{ index: number; total: number; items: any[] }> = [];
    let current: any[] = [];
    let currentWords = 0;
    for (const leaf of auditTargets) {
      const content = String(sections[leaf.id].content || '');
      const words = countContentWords(content);
      if (current.length && currentWords + words > groupLimit) {
        groups.push({ index: 0, total: 0, items: current });
        current = [];
        currentWords = 0;
      }
      current.push({ item: leaf.item, content, words });
      currentWords += words;
    }
    if (current.length) groups.push({ index: 0, total: 0, items: current });
    groups.forEach((group, index) => { group.index = index + 1; group.total = groups.length; });
    stats.content.audit_group_total = groups.length;
    stats.content.audit_group_completed = 0;
    whereRuntime('auditing');
    runtime = { ...runtime, phase: 'auditing', updated_at: new Date().toISOString() };
    await persist();
    const conflictsBySection = new Map<string, any[]>();
    for (const group of groups) {
      await pauseIfRequested();
      const allowedIds = group.items.map((entry: any) => String(entry.item.id));
      try {
        const response: any = await ai.collectJsonResponse({
          messages: buildConsistencyAuditMessages({
            group: group as any,
            globalFactsText,
            bidAnalysisFactsText,
            bidderName,
            originalCoverageConflicts,
          }),
          signal: taskCancelSignal,
          temperature: 0.1,
          logTitle: `一致性审计-${group.index}-${group.total}`,
          progressLabel: '全文一致性审计',
          failureMessage: '模型返回的一致性审计结果格式无效',
          normalizer: (value: any) => normalizeConsistencyAuditResponse(value, allowedIds),
          validator: validateConsistencyAuditResponse,
          repairMessagesBuilder: (repairContext: any) => buildConsistencyAuditRepairMessages(repairContext, allowedIds),
          max_retries: 1,
        });
        for (const conflict of response.conflicts || []) {
          const list = conflictsBySection.get(conflict.section_id) || [];
          list.push(conflict);
          conflictsBySection.set(conflict.section_id, list);
        }
        stats.content.audit_conflict_total = conflictsBySection.size;
        logs = [...logs, `一致性审计完成：第 ${group.index}/${group.total} 组，发现 ${(response.conflicts || []).length} 条冲突。`];
      } catch (error: any) {
        throwIfTaskCancelled(error);
        if (isPauseLikeError(error)) throw error;
        logs = [...logs, `一致性审计失败：第 ${group.index}/${group.total} 组，${error?.message || '模型返回无效'}，已跳过该组。`];
      }
      stats.content.audit_group_completed += 1;
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    }
    // 逐节修复（最多 2 轮；局部替换不唯一/未命中会回传 AI 重试）
    for (const [sectionId, conflicts] of conflictsBySection.entries()) {
      await pauseIfRequested();
      const leaf = leafById.get(sectionId);
      if (!leaf) continue;
      let currentContent = String(sections[sectionId]?.content || '');
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        let failures: string[] | undefined;
        try {
          const response: any = await ai.collectJsonResponse({
            messages: buildConsistencyRepairMessages({
              context: leaf.entry, conflicts, globalFactsText, bidAnalysisFactsText,
              currentContent, attempt, failures, tableRequirement,
              originalCoverageConflicts: originalCoverageConflicts.filter((conflict) => conflict.section_id === sectionId),
            }),
            signal: taskCancelSignal,
            temperature: 0.1,
            logTitle: `一致性修复-${sectionId}-${leaf.title}`,
            progressLabel: '正文一致性修复',
            failureMessage: '模型返回的正文一致性修复结果格式无效',
            normalizer: (value: any) => normalizeConsistencyRepairResponse(value, sectionId),
            validator: validateConsistencyRepairResponse,
            repairMessagesBuilder: (repairContext: any) => buildConsistencyRepairJsonRepairMessages(repairContext, sectionId),
            max_retries: 1,
          });
          if (!response.patches?.length) {
            failures = ['模型未返回可应用的 patches'];
            continue;
          }
          const applied = applyConsistencyRepairPatches(currentContent, response.patches);
          if (applied.appliedCount > 0) {
            currentContent = applied.content;
            const replaced = applySubjectReplacement(stripRepeatedChapterTitle(normalizeGeneratedMarkdown(currentContent), leaf.item), subjectReplacements);
            await saveSection(leaf, replaced, 'success');
            logs = [...logs, `一致性修复完成：${sectionId} ${leaf.title}，应用 ${applied.appliedCount} 个替换。`];
          }
          if (!applied.errors.length) {
            stats.content.audit_fix_completed = Number(stats.content.audit_fix_completed || 0) + 1;
            break;
          }
          failures = applied.errors;
        } catch (error: any) {
          throwIfTaskCancelled(error);
          if (isPauseLikeError(error)) throw error;
          failures = [error?.message || '模型返回无效'];
        }
        if (attempt === 2) {
          stats.content.audit_fix_failed = Number(stats.content.audit_fix_failed || 0) + 1;
          logs = [...logs, `一致性修复未完成：${sectionId} ${leaf.title}（${(failures || []).join('；')}）`];
        }
      }
    }
    stats.content.audit_fix_total = conflictsBySection.size;
    whereRuntime('generating');
  }

  async function runLayoutCheck(): Promise<void> {
    const issues: string[] = [];
    for (const leaf of leavesAfterReset) {
      const section = sections[leaf.id];
      if (!section || section.status !== 'success') continue;
      const content = String(section.content || '');
      if (!content.trim()) {
        issues.push(`${leaf.id} ${leaf.title}：正文为空`);
        continue;
      }
      const fences = (content.match(/^```/gm) || []).length;
      if (fences % 2 !== 0) issues.push(`${leaf.id} ${leaf.title}：代码围栏未闭合`);
      const lines = content.split(/\r?\n/);
      let tableRows: string[][] | null = null;
      let tableStart = 0;
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (line.startsWith('|') && line.endsWith('|')) {
          const cells = line.slice(1, -1).split('|').map((cell) => cell.trim());
          if (!tableRows) { tableRows = []; tableStart = index + 1; }
          tableRows.push(cells);
        } else if (tableRows) {
          if (tableRows.length >= 2 && tableRows.some((row) => row.length !== tableRows![0].length)) {
            issues.push(`${leaf.id} ${leaf.title}：第 ${tableStart} 行起的 Markdown 表格列数不一致`);
          }
          tableRows = null;
        }
      }
      if (tableRows && tableRows.length >= 2 && tableRows.some((row) => row.length !== tableRows![0].length)) {
        issues.push(`${leaf.id} ${leaf.title}：第 ${tableStart} 行起的 Markdown 表格列数不一致`);
      }
    }
    stats.content.layout_check = { checked: leavesAfterReset.length, issue_count: issues.length, issues: issues.slice(0, 50) };
    logs = [...logs, issues.length
      ? `格式自检完成：发现 ${issues.length} 项提示（不阻断导出）：${issues.slice(0, 5).join('；')}${issues.length > 5 ? '…' : ''}`
      : '格式自检完成：未发现 Markdown 表格列数/代码围栏/空正文问题。'];
    const layoutGapCheckEnabled = Boolean((generationOptions as Record<string, any>).layoutCheck
      ?? (generationOptions as Record<string, any>).layout_check);
    if (!layoutGapCheckEnabled) {
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      return;
    }
    const eligibleLeafIds = new Set(leavesAfterReset
      .filter((leaf: any) => leaf.contentMode === 'ai-generate')
      .map((leaf: any) => leaf.id));
    const layoutExportFormat = resolveLayoutExportFormat(ctx.config, plan);
    const layoutTwoColumn = isTwoColumnLayoutExportFormat(layoutExportFormat);
    const inspectLayoutGaps = async (): Promise<LayoutGap[]> => {
      const docx = await buildDocxResult({
        project_name: String(plan.projectName || plan.project_name || '投标技术文件'),
        outline: outlineData.outline as any,
        export_format: layoutExportFormat as any,
        base_dir: createWorkspacePaths(ctx.projectId).workspaceDir,
      }, { layoutCheck: true });
      const detector = (ctx as any).layoutGapDetector as
        ((bytes: Buffer, options?: { signal?: AbortSignal; layoutSources?: unknown[]; twoColumn?: boolean }) => Promise<LayoutGap[]>) | undefined;
      return (detector || measureDocxLayoutGaps)(docx.buffer, {
        signal: ctx.taskControl.signal,
        layoutSources: docx.layoutSources,
        twoColumn: layoutTwoColumn,
      });
    };
    let initialGaps: LayoutGap[];
    try {
      initialGaps = await inspectLayoutGaps();
    } catch (error: any) {
      if (isPauseLikeError(error) || pauseRequested() || ctx.taskControl.signal?.aborted) throw error;
      const message = String(error?.message || error || '未知错误');
      stats.content.layout_gap_check = { checked: false, error: message };
      logs = [...logs, `留白检测跳过（不阻断正文生成）：${message}`];
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      return;
    }
    stats.content.layout_gap_check = { checked: true, gap_count: initialGaps.length, gaps: initialGaps.slice(0, 30) };
    const supplementableGaps = initialGaps.filter((gap) => gap.section_id
      && eligibleLeafIds.has(gap.section_id)
      && Number.isFinite(Number(gap.suggested_words))
      && Number(gap.suggested_words) > 0);
    logs = [...logs, initialGaps.length
      ? `留白检测完成：发现 ${initialGaps.length} 处页尾/栏尾大留白${supplementableGaps.length ? `（其中 ${supplementableGaps.length} 处位于图片前，将自动补写）` : '（仅提示）'}：${initialGaps.slice(0, 3).map((gap) => `第 ${gap.page} 页${gap.column ? `第 ${gap.column} 栏` : ''} ${gap.gap_cm}cm，可补约 ${gap.suggested_words} 字`).join('；')}${initialGaps.length > 3 ? '…' : ''}`
      : '留白检测完成：未发现页尾/栏尾大留白。'];
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    if (!supplementableGaps.length) return;

    let attempted = 0;
    let inserted = 0;
    let failed = 0;
    let skipped = 0;
    const processedFigures = new Set<string>();
    const supplementedFigures = new Set<string>(
      Array.isArray(runtime.layout_supplemented_figures)
        ? runtime.layout_supplemented_figures.map((item: unknown) => String(item))
        : [],
    );
    for (const gap of supplementableGaps) {
      await pauseIfRequested();
      const leaf = gap.section_id ? leafById.get(gap.section_id) : undefined;
      const section = leaf ? sections[leaf.id] : undefined;
      if (!leaf || !section || section.status !== 'success') {
        skipped += 1;
        continue;
      }
      const figureKey = `${leaf.id}:${gap.image_src || ''}:${gap.image_ordinal ?? ''}`;
      if (processedFigures.has(figureKey) || supplementedFigures.has(figureKey)) {
        skipped += 1;
        continue;
      }
      processedFigures.add(figureKey);
      const location = locateMarkdownFigure(String(section.content || ''), {
        image_src: gap.image_src,
        image_ordinal: gap.image_ordinal,
      });
      if (!location) {
        skipped += 1;
        logs = [...logs, `留白补写跳过：${leaf.id} ${leaf.title}，未在正文中定位到对应图片块。`];
        continue;
      }
      attempted += 1;
      const maximum = Math.max(1, Math.floor(Number(gap.suggested_words)));
      const minimum = Math.max(1, Math.ceil(maximum * 0.7));
      try {
        const parentTitles = (leaf.entry?.parentChapters || []).map((chapter: any) => String(chapter?.title || '')).filter(Boolean);
        const chapterPath = [...parentTitles, leaf.title].filter(Boolean).join(' > ');
        const contentPlan = contentPlans.get(leaf.id) || {};
        const supplement = await generateLayoutSupplement(ai, {
          sectionTitle: leaf.title,
          chapterPath,
          writingFocus: String(contentPlan.writing_focus || ''),
          precedingText: location.precedingText || gap.preceding_text || '',
          caption: location.caption || gap.image_alt || '',
          minWords: minimum,
          maxWords: maximum,
          globalFactsText,
          globalFactsRequirement: buildLayoutFactsRequirement(plan.globalFactsMode),
          logTitle: `格式补写-${leaf.id}-${leaf.title}`,
        });
        await pauseIfRequested();
        const latestContent = String(sections[leaf.id]?.content || '');
        const latestLocation = locateMarkdownFigure(latestContent, {
          image_src: gap.image_src,
          image_ordinal: gap.image_ordinal,
        });
        if (!latestLocation) {
          skipped += 1;
          logs = [...logs, `留白补写跳过：${leaf.id} ${leaf.title}，补写期间图片块已变化。`];
          continue;
        }
        const nextContent = insertMarkdownSupplement(latestContent, latestLocation, supplement.text);
        supplementedFigures.add(figureKey);
        runtime = {
          ...runtime,
          layout_supplemented_figures: [...supplementedFigures],
          updated_at: new Date().toISOString(),
        };
        try {
          await saveSection(leaf, applySubjectReplacement(nextContent, subjectReplacements), 'success');
        } catch (saveError) {
          supplementedFigures.delete(figureKey);
          runtime = {
            ...runtime,
            layout_supplemented_figures: [...supplementedFigures],
            updated_at: new Date().toISOString(),
          };
          throw saveError;
        }
        inserted += 1;
        logs = [...logs, `留白补写完成：${leaf.id} ${leaf.title}，补写 ${supplement.words} 字（${minimum}～${maximum} 字）。`];
      } catch (error: any) {
        if (isAiQueueScopePausedError(error) || isPauseLikeError(error) || pauseRequested() || ctx.taskControl.signal?.aborted) throw error;
        failed += 1;
        logs = [...logs, `留白补写失败：${leaf.id} ${leaf.title}，${error?.message || '模型返回无效'}。`];
      }
      stats.content.layout_supplement = { attempted, inserted, failed, skipped, rechecked: false };
      await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    }
    stats.content.layout_supplement = { attempted, inserted, failed, skipped, rechecked: false };
    if (inserted > 0) {
      await pauseIfRequested();
      try {
        const remainingGaps = await inspectLayoutGaps();
        stats.content.layout_gap_check = { checked: true, gap_count: remainingGaps.length, gaps: remainingGaps.slice(0, 30) };
        stats.content.layout_supplement = {
          ...stats.content.layout_supplement,
          rechecked: true,
          remaining_gap_count: remainingGaps.length,
        };
        logs = [...logs, `留白复查完成：补写后剩余 ${remainingGaps.length} 处页尾/栏尾大留白。`];
      } catch (error: any) {
        if (isPauseLikeError(error) || pauseRequested() || ctx.taskControl.signal?.aborted) throw error;
        const message = String(error?.message || error || '未知错误');
        stats.content.layout_supplement = {
          ...stats.content.layout_supplement,
          recheck_error: message,
        };
        logs = [...logs, `留白复查跳过（不阻断正文生成）：${message}`];
      }
    }
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
  }

  /** 去表格执行器：tableRequirement=none 时把成功小节里的 Markdown/HTML 表格改写为普通文字。 */
  async function runTableCleanup(targetNodeIds: string[]): Promise<void> {
    const wanted = new Set(targetNodeIds || []);
    const targets = leavesAfterReset.filter((leaf: any) => {
      if (wanted.size && !wanted.has(leaf.id)) return false;
      const section = sections[leaf.id];
      return section?.status === 'success' && extractContentTableBlocks(section.content).length > 0;
    });
    let rewrittenCount = 0;
    let skippedCount = 0;
    stats.content.phase = 'table-cleaning';
    logs = [...logs, targets.length
      ? `开始正文去表格：发现 ${targets.length} 个小节含表格。`
      : '正文去表格检查完成：未发现需要转换的表格。'];
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    for (const leaf of targets) {
      await pauseIfRequested();
      let currentContent = String(sections[leaf.id]?.content || '');
      const originalTables = extractContentTableBlocks(currentContent);
      if (!originalTables.length) continue;
      // 与旧 runner 一致：按字符上限分批，从后往前替换，避免前面的修改影响后面表格的偏移。
      const batches = createTableCleanupBatches(originalTables).reverse();
      for (const batch of batches) {
        await pauseIfRequested();
        const allowedTableIds = new Set(batch.map((table) => table.id));
        const tableById = new Map(batch.map((table) => [table.id, table]));
        try {
          const response: any = await ai.collectJsonResponse({
            messages: buildTableCleanupMessages({ chapter: leaf.item, tables: batch }),
            signal: taskCancelSignal,
            temperature: 0.2,
            logTitle: `正文去表格-${leaf.id}-${leaf.title}`,
            progressLabel: '正文去表格',
            failureMessage: '模型返回的表格转换结果格式无效',
            normalizer: (value: any) => normalizeTableCleanupResponse(value, allowedTableIds),
            validator: validateTableCleanupResponse,
            max_retries: 1,
          });
          const edits: Array<{ start: number; end: number; text: string }> = [];
          const returnedIds = new Set<string>();
          for (const replacement of response.replacements || []) {
            const table = tableById.get(replacement.table_id);
            returnedIds.add(replacement.table_id);
            if (!table) continue;
            if (containsContentTable(replacement.replacement_text)) {
              skippedCount += 1;
              continue;
            }
            edits.push({ start: table.start, end: table.end, text: replacement.replacement_text });
          }
          skippedCount += batch.filter((table) => !returnedIds.has(table.id)).length;
          edits.sort((left, right) => right.start - left.start);
          if (edits.length) {
            for (const edit of edits) {
              currentContent = `${currentContent.slice(0, edit.start)}${edit.text}${currentContent.slice(edit.end)}`;
            }
            rewrittenCount += edits.length;
            await saveSection(leaf, applySubjectReplacement(currentContent, subjectReplacements), 'success');
          }
        } catch (error: any) {
          throwIfTaskCancelled(error);
          if (isPauseLikeError(error)) throw error;
          skippedCount += batch.length;
          logs = [...logs, `正文去表格跳过：${leaf.id} ${leaf.title}，${error?.message || '模型返回无效'}。`];
        }
        stats.content.table_cleanup = { rewritten: rewrittenCount, skipped: skippedCount };
        await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
      }
    }
    stats.content.table_cleanup = { rewritten: rewrittenCount, skipped: skippedCount };
    stats.content.phase = 'generating';
    logs = [...logs, `正文去表格完成：成功转换 ${rewrittenCount} 个表格，跳过 ${skippedCount} 个。`];
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
  }

  async function runIllustrationsIfEnabled(): Promise<void> {
    throwIfTaskCancelled();
    const opts = generationOptions as Record<string, any>;
    const clampFigureMax = (value: unknown) => {
      const num = Number(value);
      return Number.isFinite(num) ? Math.max(0, Math.min(50, Math.round(num))) : 0;
    };
    const svgEnabled = Boolean(opts.useMermaidImages ?? opts.use_mermaid_images ?? opts.useHtmlImages);
    const svgMax = svgEnabled ? clampFigureMax(opts.maxMermaidImages ?? opts.max_mermaid_images) : 0;
    const htmlEnabled = Boolean(opts.useHtmlImages ?? opts.use_html_images);
    const htmlMax = htmlEnabled ? clampFigureMax(opts.maxHtmlImages ?? opts.max_html_images) : 0;
    const aiRequested = Boolean(opts.useAiImages ?? opts.use_ai_images);
    const aiAvailable = Boolean(ai.isImageModelAvailable?.());
    const aiMax = aiRequested && aiAvailable ? clampFigureMax(opts.maxAiImages ?? opts.max_ai_images) : 0;
    const maxFigures = svgMax + aiMax + htmlMax;
    if (maxFigures <= 0) return;
    const targetSections = leavesAfterReset
      .filter((leaf: any) => sections[leaf.id]?.status === 'success' && String(sections[leaf.id]?.content || '').trim())
      .map((leaf: any) => ({ id: leaf.id, title: leaf.title, content: String(sections[leaf.id].content) }));
    if (!targetSections.length) return;
    stats.content.phase = 'illustration-generating';
    runtime = { ...runtime, phase: 'illustration-generating', updated_at: new Date().toISOString() };
    await persist();
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
    try {
      const imageLayout = resolveImageLayoutOptions(opts);
      const stageResult = await runIllustrationStage({
        workspaceDir: createWorkspacePaths(ctx.projectId).workspaceDir,
        ai: {
          collectJsonResponse: (request) => ai.collectJsonResponse(request),
          chat: (request) => ai.chat(request),
          generateImage: ai.generateImage ? (request) => ai.generateImage!(request) : undefined,
          isImageModelAvailable: ai.isImageModelAvailable ? () => ai.isImageModelAvailable!() : undefined,
        },
        sections: targetSections,
        maxFigures,
        imageLayout,
        kindBudgets: { ai: aiMax, mermaid: svgMax, html: htmlMax },
        htmlImageTypes: parseHtmlImageTypes(opts.htmlImageTypes ?? opts.html_image_types),
        monochrome: plan?.darkBidMode === 'dark',
        isPauseRequested: pauseRequested,
        createPauseError: createContentGenerationPausedError,
        onPlanUpdated: async (illustrationPlan) => {
          plan = await store.updateTechnicalPlan({ contentIllustrationPlan: illustrationPlan });
        },
        onSectionUpdated: async (info: any) => {
          const leaf = leafById.get(info.sectionId);
          if (!leaf) return;
          const nextContent = applySubjectReplacement(String(info.content || ''), subjectReplacements);
          await saveSection(leaf, nextContent, 'success');
        },
        log: (message: string) => { logs = [...logs, message]; },
      });
      throwIfTaskCancelled();
      logs = [...logs, stageResult.ran
        ? `配图完成：规划 ${stageResult.planned} 张，成功 ${stageResult.generated} 张${stageResult.failed ? `，失败 ${stageResult.failed} 张` : ''}。`
        : '配图跳过：没有可配图小节。'];
      if (stageResult.imageLayoutQuota) stats.content.image_layout_quota = stageResult.imageLayoutQuota;
    } catch (error: any) {
      throwIfTaskCancelled(error);
      if (isPauseLikeError(error) || pauseRequested()) throw error;
      logs = [...logs, `配图阶段失败（已保留正文）：${error?.message || '未知错误'}`];
    }
    stats.content.phase = 'generating';
    await updateTask({ status: 'running', logs, stats }, plan as unknown as boolean);
  }

  function whereRuntime(phase: string): void {
    stats.content.phase = phase;
  }

  function buildBusinessTableContext(currentPlan: Record<string, any>, currentOutline: Record<string, any>): BusinessTableContext {
    return {
      projectOverview: String(currentPlan.projectOverview || currentOutline.project_overview || ''),
      techRequirements: String(currentPlan.techRequirements || ''),
      bidAnalysisTasks: currentPlan.bidAnalysisTasks || {},
      globalFacts: currentPlan.globalFacts || [],
      outline: currentOutline.outline || [],
      bidSectionMode: String(currentPlan.bidSectionMode || ''),
      selectedSectionTitle: String(currentPlan.tenderFile?.selectedSectionTitle || ''),
    };
  }
}

function updateAllOutlineContent(items: any[], content: string): any[] {
  return (items || []).map((item) => ({
    ...item,
    ...(item.children?.length ? { children: updateAllOutlineContent(item.children, content) } : { content }),
  }));
}
