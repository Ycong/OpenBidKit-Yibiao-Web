// 目录生成 V2（可选主流程）：复刻桌面 outlineGenerationTaskV2 的阶段顺序与产物校验。
// Web 与桌面的关键差异：
//  - Web Agent 只有单阶段 runTask；这里用 persistent_task(create/resume) 让同一 Pi Session
//    跨多次 runTask 调用延续，每个阶段一次调用，阶段间由 runner 校验并推进；
//  - Web Agent 单飞：目录阶段与模板阶段串行，模板失败/跳过不影响已经完成的目录；
//  - 模板抽取复用 Web extractBidTemplate，并消费 v2 的 source 区间，不再使用定位 Agent。
import fs from 'node:fs';
import path from 'node:path';
import type { TaskRunnerContext } from '../types';
import {
  isAgentBusyResult,
  type AgentRunTaskPayload,
  type AgentRunTaskSuccessResult,
  type AgentValidationCandidate,
  type AgentValidationContext,
} from '../../agent/types';
import {
  deletePersistentAgentTask,
  getPersistentAgentTaskPaths,
  loadPersistentAgentTask,
  OUTLINE_AGENT_TASK_KEY,
  updatePersistentAgentTask,
} from '../../agent/pi/piPersistentTaskStore';
import { createTechnicalPlanStore } from '../../technical-plan/store';
import { createWorkspacePaths } from '../../document/paths';
import { extractAppendixSpecs } from '../../technical-plan/appendixSpecs';
import { getOpenXmlHelperService } from '../../openxml/service';
import { prepareTenderStructure } from '../../technical-plan/outlineNodeClassification';
import { collectOutlineLeaves, normalizeOutlineMode } from '../../technical-plan/outlineModes';
import {
  BID_TEMPLATE_DIR_NAME,
  createBidTemplateService,
  hasBidTemplateFiles,
} from '../../technical-plan/bidTemplate';
import {
  buildOutlineSectionHint,
  collectFormatSources,
  collectTemplateItems,
  createFormatOutlinePrompt,
  filterOutlineByModeV2,
  SELECTION_ONLY_FIELDS,
  type V2TemplateItem,
} from '../utils/outlineFormatExtraction';
import * as V2 from '../utils/outlineGenerationV2';

interface TaskLike {
  task_id?: string;
  stats?: Record<string, any>;
  [key: string]: unknown;
}

interface TemplateRunResult {
  status: 'success' | 'skipped' | 'error';
  field_count: number;
  error?: string;
}

/** 测试注入点；生产代码全部使用默认实现。 */
export interface OutlineGenerationV2Deps {
  store?: ReturnType<typeof createTechnicalPlanStore>;
  workspaceStore?: { updateTechnicalPlan(partial: Record<string, unknown>): Promise<Record<string, unknown>> };
  openXmlService?: any;
  createBidTemplateService?: typeof createBidTemplateService;
  clearBidTemplateDirectory?: (projectId: number) => void;
}

function normalizeWordWan(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number * 100) / 100 : 0;
}

function normalizeWebWordControlOptions(value: unknown): Record<string, unknown> {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const fromActual = (wan: unknown, actual: unknown): number => {
    const wanValue = normalizeWordWan(wan);
    if (wanValue > 0) return wanValue;
    const actualValue = Number(actual);
    return Number.isFinite(actualValue) && actualValue > 0 ? Math.round((actualValue / 10000) * 100) / 100 : 0;
  };
  return {
    minWordsWan: fromActual(input.minWordsWan, input.minimumWords),
    maxWordsWan: fromActual(input.maxWordsWan, input.maximumWords),
    wordsPerSectionWan: fromActual(input.wordsPerSectionWan, input.sectionWords),
    forceSectionWords: input.forceSectionWords === true,
  };
}

function buildOutlineWordControlSnapshot(options: Record<string, unknown>, outline?: any): Record<string, unknown> {
  const minWords = Math.round(Number(options.minWordsWan || 0) * 10000);
  const maxWords = Math.round(Number(options.maxWordsWan || 0) * 10000);
  const wordsPerSection = Math.round(Number(options.wordsPerSectionWan || 0) * 10000);
  const rootCount = Array.isArray(outline?.outline) ? outline.outline.length : 0;
  const estimatedMinPages = minWords > 0 ? Math.max(1, Math.round(minWords / 500)) : 0;
  const estimatedMaxPages = maxWords > 0 ? Math.max(1, Math.round(maxWords / 500)) : 0;
  const estimatedSectionCount = wordsPerSection > 0 && (minWords > 0 || maxWords > 0)
    ? Math.max(1, Math.ceil((minWords || maxWords) / wordsPerSection))
    : 0;
  return {
    ...options,
    minWords,
    maxWords,
    wordsPerSection,
    estimatedMinPages,
    estimatedMaxPages,
    estimatedSectionCount,
    rootCount,
    capturedAt: new Date().toISOString(),
  };
}

function uniqueFiles(files: Array<{ path: string; content: string }>): Array<{ path: string; content: string }> {
  const map = new Map<string, { path: string; content: string }>();
  for (const file of files) {
    if (!file?.path) continue;
    map.set(file.path, { path: file.path, content: String(file.content ?? '') });
  }
  return [...map.values()];
}

function readWorkspaceFile(workspaceDir: string, file: string): string {
  try {
    return fs.readFileSync(path.join(workspaceDir, file), 'utf8');
  } catch {
    return '';
  }
}

function issuesToError(issues: V2.ValidationIssue[]): Error & { issues?: V2.ValidationIssue[] } {
  const message = issues
    .map((issue) => `[${issue.file}${issue.path ? ` ${issue.path}` : ''}] ${issue.message}`)
    .join('\n');
  const error = new Error(message || '阶段产物校验失败') as Error & { issues?: V2.ValidationIssue[] };
  error.issues = issues;
  return error;
}

function resultValue(result: AgentRunTaskSuccessResult): any {
  const raw = result.validation_result as any;
  const value = raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
  if (!value || typeof value !== 'object') throw new Error('Agent 未返回有效的阶段校验结果');
  return value;
}

function clearBidTemplateDirectory(projectId: number): void {
  const paths = createWorkspacePaths(projectId);
  fs.rmSync(path.join(paths.technicalPlanDir, BID_TEMPLATE_DIR_NAME), { recursive: true, force: true });
}

/** 阶段产物 snake_case 转回 Web 现有大纲 camelCase 协议。 */
function toWebOutlineNode(node: any): any {
  const children = Array.isArray(node?.children) && node.children.length
    ? node.children.map(toWebOutlineNode)
    : null;
  return {
    id: node.id,
    title: node.title,
    description: node.description || '',
    ...(node.number ? { number: node.number } : {}),
    ...(children
      ? { children }
      : {
          contentMode: node.content_mode,
          ...(node.content_mode === 'rule-page' && node.rule_basis ? { ruleBasis: node.rule_basis } : {}),
        }),
  };
}

function toWebOutline(outline: { outline?: any[] }): { outline: any[] } {
  return { outline: (outline?.outline || []).map(toWebOutlineNode) };
}

async function loadKnowledgeFiles(knowledgeBaseService: unknown, documentIds: string[]): Promise<Array<{ path: string; content: string }>> {
  if (!documentIds.length) return [];
  const kb = knowledgeBaseService as {
    readMarkdown?: (documentId: string) => Promise<string>;
    getOutlineReferences?: (ids: string[]) => { items?: Array<{ id?: string; title?: string; resume?: string }> };
  } | null;
  const references: Array<{ markdown?: string; title?: string; resume?: string }> = [];
  if (typeof kb?.readMarkdown === 'function') {
    for (const id of documentIds) {
      try {
        const markdown = await kb.readMarkdown(id);
        if (String(markdown || '').trim()) references.push({ markdown });
      } catch {
        // 单个参考资料读取失败不阻塞目录生成。
      }
    }
  }
  if (!references.length && typeof kb?.getOutlineReferences === 'function') {
    try {
      const items = kb.getOutlineReferences(documentIds)?.items || [];
      for (const item of items) {
        const content = [item.title ? `# ${item.title}` : '', item.resume || ''].filter(Boolean).join('\n');
        if (content.trim()) references.push({ markdown: content });
      }
    } catch {
      // 参考资料降级为空，由提示词要求基于已有材料生成。
    }
  }
  return V2.buildKnowledgeFiles(references);
}

export async function runOutlineGenerationV2(ctx: TaskRunnerContext, deps: OutlineGenerationV2Deps = {}): Promise<void> {
  const workspaceStore = deps.workspaceStore || ctx.workspaceStore as unknown as {
    updateTechnicalPlan(partial: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
  const store = deps.store || createTechnicalPlanStore(ctx.prisma);
  const openXmlService = deps.openXmlService || getOpenXmlHelperService();
  const clearTemplate = deps.clearBidTemplateDirectory || clearBidTemplateDirectory;
  const makeBidTemplateService = deps.createBidTemplateService || createBidTemplateService;
  const payload = (ctx.payload || {}) as Record<string, any>;
  const agentService = ctx.agentService;
  if (!agentService?.runTask) throw new Error('Agent 服务不可用，无法执行目录生成 v2 流程');

  const storedPlan = (await store.loadTechnicalPlan(ctx.projectId)) || {} as Record<string, any>;
  const outlineMode = normalizeOutlineMode(payload.outline_mode ?? payload.outlineMode ?? storedPlan.outlineMode, 'aligned');
  const outlineExpansionMode = String(storedPlan.outlineExpansionMode || payload.outline_expansion_mode || 'ai-complement');
  const outlineModeFilter = outlineMode === 'aligned' ? 'response-file' : outlineMode;
  const standaloneTechnical = outlineMode === 'standalone-technical' || outlineMode === 'aligned';
  const formatExtraction = !standaloneTechnical;
  const hasOriginalPlan = Boolean(storedPlan.originalPlanFile);
  const originalOnly = hasOriginalPlan && outlineExpansionMode === 'original-only';
  const bidAnalysisTasks = (storedPlan.bidAnalysisTasks || {}) as Record<string, any>;
  const technicalScoreTask = bidAnalysisTasks.techRequirements;
  const technicalScoreContent = String(
    storedPlan.techRequirements
    || (technicalScoreTask && typeof technicalScoreTask === 'object' ? technicalScoreTask.content : technicalScoreTask)
    || '',
  ).trim();
  const technicalScoreMissing = !technicalScoreContent || V2.isMissingTechnicalScoreItems(technicalScoreContent);
  // aligned 是 Web 现有默认（技术方案）模式：没有技术评分时沿用 Web 行为自动按无评分项模式处理。
  if (outlineMode !== 'standalone-business' && outlineMode !== 'aligned') {
    if (!technicalScoreContent) throw new Error('请先完成技术评分要求解析，再生成目录');
    if (technicalScoreMissing && payload.no_technical_score_mode !== true) {
      throw new Error('请先确认是否以无技术评分项模式生成目录');
    }
  }
  const noTechnicalScoreMode = technicalScoreMissing;
  const referenceIds = V2.normalizeReferenceDocumentIds({
    referenceKnowledgeDocumentIds: Array.isArray(payload.reference_knowledge_document_ids)
      ? payload.reference_knowledge_document_ids
      : (Array.isArray(payload.referenceKnowledgeDocumentIds) ? payload.referenceKnowledgeDocumentIds : storedPlan.referenceKnowledgeDocumentIds),
  });
  const webWordControlOptions = normalizeWebWordControlOptions(
    payload.outline_word_control_options
    || payload.outlineWordControlOptions
    || storedPlan.outlineWordControlOptions,
  );
  const wordControlOptions = V2.wordControlOptionsFromWeb(webWordControlOptions);
  let targetLeafCount = V2.deriveTargetLeafCount(wordControlOptions);
  const responseFileRequirements = String(
    bidAnalysisTasks.responseFileRequirements?.content
    || (storedPlan as Record<string, any>).responseFileRequirements
    || '',
  );
  const projectOverview = String(storedPlan.projectOverview || '');
  const originalPlan = hasOriginalPlan ? await store.readOriginalPlanMarkdown(ctx.projectId) : '';
  const knowledgeFiles = noTechnicalScoreMode && originalOnly ? [] : await loadKnowledgeFiles(ctx.knowledgeBaseService, referenceIds);

  // 与桌面 startOutlineGeneration 的 beforeStart 对齐：清空旧目录/正文/模板产物及旧持久会话。
  deletePersistentAgentTask(OUTLINE_AGENT_TASK_KEY);
  clearTemplate(ctx.projectId);
  await store.updateTechnicalPlan(ctx.projectId, {
    outlineMode,
    outlineExpansionMode,
    referenceKnowledgeDocumentIds: referenceIds,
    outlineWordControlOptions: webWordControlOptions,
    outlineData: null,
    outlineWordControlSnapshot: undefined,
    contentGenerationTask: undefined,
    contentGenerationSections: {},
    contentGenerationPlans: {},
    contentGenerationRuntime: undefined,
  });

  let logs = ['开始生成目录（v2 多阶段）。'];
  let currentProgress = 6;
  let task = (await ctx.updateTask({ status: 'running', progress: currentProgress, logs }, true)) as unknown as TaskLike;
  let agentStats: Record<string, any> = {
    task_key: OUTLINE_AGENT_TASK_KEY,
    run_id: task.task_id,
    resume_payload: {
      reference_knowledge_document_ids: referenceIds,
      outline_mode: outlineMode,
      outline_expansion_mode: outlineExpansionMode,
      word_control_options: wordControlOptions,
      no_technical_score_mode: noTechnicalScoreMode,
    },
    status: 'running',
    phase: 'initial-outline',
    agent_connection: 'running',
    session_file: '',
  };
  task = (await ctx.updateTask({
    stats: { ...(task.stats || {}), agent: agentStats },
  }, true)) as unknown as TaskLike;

  // 串行化任务状态写入：Agent 活动回调异步到达时，不能晚于成功/失败收尾把状态改回 running。
  let updateQueue: Promise<unknown> = Promise.resolve();
  const enqueueUpdate = <T>(run: () => Promise<T>): Promise<T> => {
    const next = updateQueue.then(run, run);
    updateQueue = next.catch(() => undefined);
    return next;
  };
  const flushUpdates = async (): Promise<void> => {
    await updateQueue.catch(() => undefined);
  };
  const publish = async (message: string, progress = currentProgress, statsPatch: Record<string, any> = {}): Promise<void> => {
    await enqueueUpdate(async () => {
      const text = String(message || '').trim();
      if (text && logs[logs.length - 1] !== text) logs = [...logs, text];
      currentProgress = Math.max(currentProgress, Math.min(99, progress));
      task = (await ctx.updateTask({
        status: 'running',
        progress: currentProgress,
        logs,
        ...(Object.keys(statsPatch).length
          ? { stats: { ...(task.stats || {}), ...statsPatch } }
          : {}),
      }, true)) as unknown as TaskLike;
    });
  };
  const setAgentStats = async (partial: Record<string, unknown>): Promise<void> => {
    agentStats = { ...agentStats, ...partial };
    await enqueueUpdate(async () => {
      task = (await ctx.updateTask({
        stats: { ...(task.stats || {}), agent: agentStats },
      }, true)) as unknown as TaskLike;
    });
  };
  const markPersistent = (partial: Record<string, unknown>): void => {
    try {
      updatePersistentAgentTask(OUTLINE_AGENT_TASK_KEY, partial);
    } catch {
      // 持久会话状态只用于诊断/恢复提示，写失败不改变业务结果。
    }
  };

  let lastActivity = '';
  const handleActivity = (event: { message?: unknown; visible?: boolean }): void => {
    const title = V2.formatProgressTitle(event?.message);
    if (!title || event?.visible === false || title === lastActivity) return;
    lastActivity = title;
    void publish(title, Math.max(currentProgress, 20)).catch(() => undefined);
  };

  const baseJsonSchemas: Record<string, object> = {
    [V2.OUTLINE_OUTPUT_FILE]: V2.OUTLINE_JSON_SCHEMA,
    ...(!noTechnicalScoreMode ? {
      [V2.TECHNICAL_SCORE_GROUPS_FILE]: V2.TECHNICAL_SCORE_GROUPS_SCHEMA,
      [V2.SCORE_DIRECTORY_PLAN_FILE]: V2.SCORE_DIRECTORY_PLAN_SCHEMA,
      [V2.LEAF_ALLOCATION_FILE]: V2.createLeafAllocationSchema(),
    } : {}),
    [V2.OUTLINE_REVIEW_FILE]: V2.OUTLINE_REVIEW_SCHEMA,
  };

  let confirmedOutline: any[] = [];
  let selectedOutline: any[] = [];
  let templateItems: V2TemplateItem[] = [];
  let inPlaceBodyAnchorIds = new Set<string>();
  let anchorNodeIds = new Set<string>();
  let technicalBranches: Array<{ node_id: string; node_title: string }> = [];
  let technicalScoreGroups: any = null;
  let scoreDirectoryPlan: any = null;
  let allowRootChanges = false;
  let fixedAiLeafCount = 0;
  let allocatedAiLeafCount: number | null = null;
  let finalOutline: { outline: any[] } | null = null;
  let knownNodeIds = new Set<string>();
  let actualLeafCount = 0;
  let leafWarning = '';
  let wordAdjustmentAttempts = 0;
  let outlineReview: any = null;
  let templateResult: TemplateRunResult | null = null;
  let tenderStructure: any = null;
  const initialFiles: Array<{ path: string; content: string }> = [];
  let taskInstruction = '';

  const runStage = async (input: {
    stage: V2.V2Stage;
    mode?: 'create' | 'resume';
    title?: string;
    prompt: string;
    outputFile: string;
    files: Array<{ path: string; content: string }>;
    schemas: Record<string, object>;
    validateOutput: AgentRunTaskPayload['validateOutput'];
  }): Promise<AgentRunTaskSuccessResult> => {
    await setAgentStats({ phase: input.stage, status: 'running', agent_connection: 'running' });
    if (input.mode !== 'create') {
      markPersistent({ status: 'running', phase: input.stage, agent_connection: 'running' });
    }
    const result = await agentService.runTask({
      task_id: task.task_id,
      title: input.title || '技术方案目录生成 V2',
      summary_enabled: false,
      prompt: input.prompt,
      output_file: input.outputFile,
      files: uniqueFiles(input.files),
      signal: ctx.taskControl.signal,
      persistent_task: {
        task_key: OUTLINE_AGENT_TASK_KEY,
        mode: input.mode || 'resume',
        initial_stage: input.stage,
      },
      json_validation_schemas: input.schemas,
      max_retries: 1,
      validateOutput: input.validateOutput,
      onActivity: handleActivity,
      project_id: ctx.projectId,
    });
    if (isAgentBusyResult(result)) {
      const error = new Error('Agent 正在执行其他任务，目录生成 v2 无法继续，请稍后重试。') as Error & { code?: string };
      error.code = 'AGENT_BUSY';
      throw error;
    }
    let sessionFile = '';
    try {
      sessionFile = String(loadPersistentAgentTask(OUTLINE_AGENT_TASK_KEY)?.state.session_file || '');
    } catch {
      sessionFile = '';
    }
    await setAgentStats({
      phase: input.stage,
      status: 'running',
      agent_connection: 'idle',
      ...(result.session_id ? { session_id: result.session_id } : {}),
      ...(sessionFile ? { session_file: sessionFile } : {}),
    });
    return result;
  };

  const baseStageValidator = (stage: V2.V2Stage) => async (
    candidate: AgentValidationCandidate,
    context: AgentValidationContext,
  ): Promise<{ value: Record<string, any>; issues: V2.ValidationIssue[] }> => {
    const workspaceDir = context.workspace_dir || getPersistentAgentTaskPaths(OUTLINE_AGENT_TASK_KEY).workspaceDir;
    const outputs: Record<string, any> = {};
    const issues: V2.ValidationIssue[] = [];
    for (const file of V2.STAGE_OUTPUT_FILES[stage]) {
      const content = file === V2.OUTLINE_OUTPUT_FILE
        ? candidate.output_content
        : readWorkspaceFile(workspaceDir, file);
      let report: V2.ValidationReport;
      if (file === V2.OUTLINE_OUTPUT_FILE) {
        report = V2.validateOutlineOutput(content, knownNodeIds);
      } else if (file === V2.TECHNICAL_SCORE_GROUPS_FILE) {
        report = V2.validateJsonOutput(content, file, V2.validateTechnicalScoreGroupsSchema);
      } else if (file === V2.SCORE_DIRECTORY_PLAN_FILE) {
        report = V2.validateJsonOutput(content, file, V2.validateScoreDirectoryPlanSchema);
      } else if (file === V2.LEAF_ALLOCATION_FILE) {
        report = V2.validateJsonOutput(content, file, V2.validateLeafAllocationSchema);
      } else if (file === V2.OUTLINE_REVIEW_FILE) {
        report = V2.validateJsonOutput(content, file, V2.validateOutlineReviewSchema);
      } else {
        report = { value: null, issues: [{ severity: 'blocking', file, message: `未知阶段产物：${file}` }] };
      }
      outputs[file] = report.value;
      issues.push(...report.issues);
    }
    if (stage === 'score-planning' && !issues.length) {
      const planningReport = V2.validateScorePlanningOutline(
        candidate.output_content,
        outputs[V2.SCORE_DIRECTORY_PLAN_FILE],
        confirmedOutline,
      );
      issues.push(...planningReport.issues);
      if (planningReport.value) Object.assign(outputs, planningReport.value);
    }
    if (V2.CONFIRMED_OUTLINE_LOCKED_STAGES.has(stage) && !allowRootChanges && !issues.length) {
      issues.push(...V2.collectConfirmedOutlineIssues(
        outputs[V2.OUTLINE_OUTPUT_FILE]?.outline,
        confirmedOutline,
        anchorNodeIds,
      ));
    }
    if (issues.length) throw issuesToError(issues);
    return { value: outputs, issues: [] };
  };

  const prepareInitialFiles = (): void => {
    if (originalOnly) {
      initialFiles.push({ path: '原方案.md', content: originalPlan });
      taskInstruction = noTechnicalScoreMode
        ? V2.ORIGINAL_ONLY_DIRECTORY_RULE
        : '只根据原方案材料提取一级目录。';
      return;
    }
    if (noTechnicalScoreMode) {
      initialFiles.push(
        { path: '响应文件要求.md', content: responseFileRequirements },
        { path: '项目概述.md', content: projectOverview },
        ...(hasOriginalPlan ? [{ path: '原方案.md', content: originalPlan }] : []),
        ...knowledgeFiles,
      );
      taskInstruction = standaloneTechnical
        ? '招标文件已确认没有技术评分项。根据已有资料和专业经验生成技术文件一级目录，不得判断或补造评分项。'
        : '招标文件已确认没有技术评分项。优先按响应文件要求生成一级目录，并根据已有资料和专业经验补充必要的技术方案入口，不得判断或补造评分项。';
      return;
    }
    initialFiles.push(
      { path: '响应文件要求.md', content: responseFileRequirements },
      ...(standaloneTechnical ? [{ path: '技术评分信息.md', content: technicalScoreContent }] : []),
      { path: '项目概述.md', content: projectOverview },
      ...(hasOriginalPlan ? [{ path: '原方案.md', content: originalPlan }] : []),
    );
    taskInstruction = standaloneTechnical
      ? '严格按照技术评分信息.md 中适合技术方案响应的评分大项组织一级目录，只生成技术方案独立分册。评分大项原文、顺序和数量是一级目录的权威依据；响应文件要求.md 只提供装订和响应约束，项目概述.md 仅用于理解背景和术语，原方案.md 仅用于参考下级标题表达。'
      : hasOriginalPlan
        ? '严格按照响应文件要求.md 组织一级目录，它是目录结构和标题来源的唯一依据。项目概述.md 仅用于理解背景和术语，不得据此新增一级目录；原方案.md 仅用于参考标题表达。'
        : '严格按照响应文件要求.md 组织一级目录，它是目录结构和标题来源的唯一依据。项目概述.md 仅用于理解背景和术语，不得据此新增一级目录。';
  };

  try {
    if (formatExtraction || !originalOnly) {
      await publish('正在读取招标原文结构', 10);
      tenderStructure = await prepareTenderStructure({
        projectId: ctx.projectId,
        store,
        openXmlService,
        signal: ctx.taskControl.signal,
      });
    }
    const sectionHint = buildOutlineSectionHint(storedPlan as Record<string, any>);
    prepareInitialFiles();

    const baseInitialPrompt = formatExtraction
      ? createFormatOutlinePrompt({
          structure: tenderStructure,
          fallbackInstruction: taskInstruction,
          sectionHint,
          outputRequirements: V2.createOutputFileRequirements('initial-outline'),
          outputFile: V2.OUTLINE_OUTPUT_FILE,
        })
      : V2.createInitialPrompt(taskInstruction, {
          noTechnicalScoreMode,
          tenderStructure,
          sectionHint,
        });
    const initialRequiredInlineFiles = formatExtraction
      ? tenderStructure.files
      : originalOnly
        ? initialFiles
        : initialFiles.filter((file) => file.path !== '原方案.md' && !file.path.startsWith('参考知识库/'));
    const initialOptionalInlineFiles = formatExtraction
      ? initialFiles.filter((file) => !file.path.startsWith('参考知识库/'))
      : originalOnly
        ? []
        : [
            ...(tenderStructure ? tenderStructure.files : []),
            ...initialFiles.filter((file) => file.path === '原方案.md'),
          ];

    await publish('Agent 正在提取一级目录', 20, { agent: agentStats });
    const initialResult = await runStage({
      stage: 'initial-outline',
      mode: 'create',
      title: '投标文件一级目录生成',
      prompt: V2.appendInlineInputFiles(
        baseInitialPrompt,
        initialRequiredInlineFiles,
        initialOptionalInlineFiles,
        V2.INLINE_STRUCTURE_MAX_CHARS,
      ),
      outputFile: V2.OUTLINE_OUTPUT_FILE,
      // Web 没有 prepare_output_files：通过写入空文件预建目标产物。
      files: [
        ...initialFiles,
        ...(tenderStructure ? tenderStructure.files : []),
        { path: V2.OUTLINE_OUTPUT_FILE, content: '' },
      ],
      schemas: {
        ...baseJsonSchemas,
        [V2.OUTLINE_OUTPUT_FILE]: formatExtraction
          ? V2.FORMAT_OUTLINE_JSON_SCHEMA
          : tenderStructure
            ? V2.STANDALONE_TECH_INITIAL_SCHEMA
            : V2.OUTLINE_JSON_SCHEMA,
      },
      validateOutput: (candidate: AgentValidationCandidate) => {
        const report = formatExtraction
          ? V2.validateFormatOutlineOutput(candidate.output_content, tenderStructure)
          : V2.validateStandaloneTechInitialOutput(candidate.output_content, tenderStructure);
        if (report.issues.length) throw issuesToError(report.issues);
        return { value: report.value, issues: [] };
      },
    });
    const generated = resultValue(initialResult);
    const rawItems = generated.outline || [];
    selectedOutline = filterOutlineByModeV2(rawItems, outlineModeFilter);
    if (!selectedOutline.length) {
      throw new Error('按当前生成范围过滤后没有可保留的目录项，请核对生成设置中的生成范围');
    }
    const formatSources = collectFormatSources(selectedOutline);
    templateItems = formatExtraction ? collectTemplateItems(selectedOutline) : [];
    confirmedOutline = V2.stripOutlineFields(selectedOutline, SELECTION_ONLY_FIELDS);
    try {
      const appendixSpecs = extractAppendixSpecs(
        selectedOutline,
        tenderStructure,
        createWorkspacePaths(ctx.projectId).workspaceDir,
      );
      if (typeof store.writeAppendixSpecs === 'function') {
        await store.writeAppendixSpecs(ctx.projectId, appendixSpecs);
      }
    } catch {
      // 附表原表规格抽取失败不影响目录主流程；后续正文阶段可重新补提。
    }
    inPlaceBodyAnchorIds = V2.collectInPlaceBodyAnchorIds(confirmedOutline);
    knownNodeIds = V2.collectOutlineIds(confirmedOutline);
    task = (await ctx.updateTask({
      stats: { ...(task.stats || {}), format_sources: formatSources, agent: agentStats },
    }, true)) as unknown as TaskLike;

    const confirmedAiLeafIds = V2.collectAiLeaves(confirmedOutline);
    const requiresTechnicalDirectoryGeneration = confirmedAiLeafIds.length > 0;
    if (noTechnicalScoreMode) anchorNodeIds = new Set(confirmedAiLeafIds);
    const extractTemplate = templateItems.length > 0;
    await publish(
      extractTemplate && requiresTechnicalDirectoryGeneration
        ? '一级目录已提取，开始生成目录（模板抽取将在目录定稿后执行）'
        : extractTemplate
          ? '一级目录已提取，开始抽取投标模版'
          : requiresTechnicalDirectoryGeneration && noTechnicalScoreMode
            ? '一级目录已提取，开始按无技术评分项模式生成目录'
            : standaloneTechnical
              ? '一级目录已提取，开始生成技术文件目录'
              : requiresTechnicalDirectoryGeneration
                ? '一级目录已提取，当前无可抽取的投标模版，开始生成完整目录'
                : '一级目录已提取，所选目录无需展开子目录',
      35,
    );

    const reviewFile = (): { path: string; content: string } => ({
      path: V2.OUTLINE_OUTPUT_FILE,
      content: JSON.stringify({ outline: confirmedOutline }, null, 2),
    });
    const techScoreFile = (): { path: string; content: string } => ({
      path: '技术评分信息.md',
      content: technicalScoreContent,
    });

    const continueWithChildrenGeneration = async (allocations: Array<{ node_id: string; leaf_count?: number }>): Promise<void> => {
      await publish('Agent 正在生成子目录', 55);
      const childrenFiles = [
        reviewFile(),
        {
          path: V2.LEAF_ALLOCATION_FILE,
          content: JSON.stringify({
            mode: targetLeafCount === null ? 'agent-decides' : 'allocated',
            target_ai_leaf_count: targetLeafCount,
            fixed_ai_leaf_count: fixedAiLeafCount,
            allocatable_ai_leaf_count: allocatedAiLeafCount,
            allocations,
          }, null, 2),
        },
      ];
      const planningInlineFiles = [
        ...(technicalScoreGroups ? [{ path: V2.TECHNICAL_SCORE_GROUPS_FILE, content: JSON.stringify(technicalScoreGroups, null, 2) }] : []),
        ...(scoreDirectoryPlan ? [{ path: V2.SCORE_DIRECTORY_PLAN_FILE, content: JSON.stringify(scoreDirectoryPlan, null, 2) }] : []),
      ];
      const childrenResult = await runStage({
        stage: 'children_generation',
        prompt: V2.appendInlineInputFiles(
          V2.createChildrenPrompt({
            hasOriginalPlan,
            originalOnly,
            targetLeafCount,
            allowRootChanges,
            standaloneTechnical,
          }),
          [...childrenFiles, ...planningInlineFiles],
          [],
          V2.INLINE_STAGE_FILES_MAX_CHARS,
        ),
        outputFile: V2.OUTLINE_OUTPUT_FILE,
        files: [
          ...childrenFiles,
          ...planningInlineFiles,
          techScoreFile(),
          ...initialFiles,
          ...knowledgeFiles,
        ],
        schemas: baseJsonSchemas,
        validateOutput: baseStageValidator('children_generation'),
      });
      const outputs = resultValue(childrenResult);
      finalOutline = outputs[V2.OUTLINE_OUTPUT_FILE];
      knownNodeIds = V2.collectOutlineIds(finalOutline!.outline);
      if (!noTechnicalScoreMode) {
        scoreDirectoryPlan = V2.synchronizeScoreDirectoryPlan(scoreDirectoryPlan, finalOutline!.outline);
      }
      actualLeafCount = V2.countAiLeaves(finalOutline!.outline);
    };

    const continueWithOutlineReview = async (): Promise<void> => {
      if (!finalOutline) throw new Error('目录尚未生成，无法进入最终审核');
      const reviewContext = V2.buildOutlineReviewContext({
        outline: finalOutline,
        scoreDirectoryPlan,
        targetLeafCount,
      });
      const files = [
        { path: V2.OUTLINE_OUTPUT_FILE, content: JSON.stringify(finalOutline, null, 2) },
        ...(!noTechnicalScoreMode ? [{ path: V2.SCORE_DIRECTORY_PLAN_FILE, content: JSON.stringify(scoreDirectoryPlan, null, 2) }] : []),
        { path: V2.OUTLINE_REVIEW_CONTEXT_FILE, content: JSON.stringify(reviewContext, null, 2) },
      ];
      const reviewMaterials = noTechnicalScoreMode
        ? (originalOnly ? [{ path: '原方案.md', content: originalPlan }] : [])
        : [{ path: '技术评分信息.md', content: technicalScoreContent }];
      await publish('子目录生成完成，Agent 正在审核并修复目录', 88);
      const inputFiles = [...files, ...reviewMaterials];
      const reviewResult = await runStage({
        stage: 'outline_review',
        prompt: noTechnicalScoreMode
          ? V2.createNoTechnicalScoreReviewPrompt({
              targetLeafCount,
              actualLeafCount,
              originalOnly,
              inputFiles,
            })
          : V2.createOutlineReviewPrompt({
              targetLeafCount,
              actualLeafCount,
              allowRootChanges,
              inputFiles,
            }),
        outputFile: V2.OUTLINE_OUTPUT_FILE,
        files: [
          ...inputFiles,
          ...(noTechnicalScoreMode ? [] : [techScoreFile()]),
          ...knowledgeFiles,
          { path: V2.OUTLINE_REVIEW_FILE, content: '' },
        ],
        schemas: {
          ...baseJsonSchemas,
          ...(!noTechnicalScoreMode ? { [V2.SCORE_DIRECTORY_PLAN_FILE]: V2.SCORE_DIRECTORY_PLAN_SCHEMA } : {}),
        },
        validateOutput: baseStageValidator('outline_review'),
      });
      const outputs = resultValue(reviewResult);
      outlineReview = outputs[V2.OUTLINE_REVIEW_FILE];
      finalOutline = outputs[V2.OUTLINE_OUTPUT_FILE];
      knownNodeIds = V2.collectOutlineIds(finalOutline!.outline);
      if (!noTechnicalScoreMode) {
        scoreDirectoryPlan = V2.synchronizeScoreDirectoryPlan(scoreDirectoryPlan, finalOutline!.outline);
      }
      actualLeafCount = V2.countAiLeaves(finalOutline!.outline);
      if (targetLeafCount !== null) {
        if (actualLeafCount === targetLeafCount) {
          leafWarning = '';
        } else if (leafWarning) {
          leafWarning = `AI 生成小节目标为 ${targetLeafCount}，用户已确认最终保留当前 ${actualLeafCount} 个。`;
        }
      }
      const reviewMessage = outlineReview?.status === 'passed'
        ? '目录审核通过'
        : outlineReview?.status === 'simple_fix'
          ? '目录审核完成，Agent 已自动微调简单问题'
          : outlineReview?.status === 'user_feedback'
            ? '目录审核完成，已按用户反馈修复'
            : '目录审核完成，用户选择保留当前目录';
      await publish(reviewMessage, 95);
    };

    const askLeafAdjustment = async (): Promise<{ option_id: string; custom_answer?: string }> => {
      const question = `当前完整目录共有 ${actualLeafCount} 个“通用AI生成”叶子节点，目标为 ${targetLeafCount} 个（可接受范围 ${Math.max(1, (targetLeafCount as number) - 2)} 至 ${(targetLeafCount as number) + 2} 个）。请选择处理方式：保留当前结果，或允许 Agent 调整小节数量。`;
      const options = [
        { id: 'accept', label: '接受当前结果', description: '保持当前目录并进入最终审核。', recommended: true, custom: false },
        { id: 'adjust', label: '允许 Agent 自行调整', description: '由 Agent 在不破坏目录质量的前提下合理调整一次。', custom: false },
        { id: 'custom', label: '自定义需求', description: '按用户填写的具体要求调整。', custom: true },
      ];
      if (typeof agentService.requestQuestion !== 'function') {
        return { option_id: 'accept' };
      }
      const request = agentService.requestQuestion({
        task_id: task.task_id,
        task_title: 'AI 生成小节数量确认',
        project_id: ctx.projectId,
        question,
        options,
        metadata: { stage: 'leaf_adjustment', target_leaf_count: targetLeafCount, current_leaf_count: actualLeafCount },
      });
      return new Promise((resolve, reject) => {
        const signal = ctx.taskControl.signal;
        if (signal?.aborted) {
          reject(signal.reason instanceof Error ? signal.reason : new Error('任务已取消'));
          return;
        }
        const onAbort = () => reject(signal?.reason instanceof Error ? signal.reason : new Error('任务已取消'));
        signal?.addEventListener('abort', onAbort, { once: true });
        request.then(
          (resolution) => {
            signal?.removeEventListener('abort', onAbort);
            resolve(resolution);
          },
          (error) => {
            signal?.removeEventListener('abort', onAbort);
            reject(error);
          },
        );
      });
    };

    const handleLeafCount = async (): Promise<void> => {
      let attempts = 0;
      while (targetLeafCount !== null && actualLeafCount !== targetLeafCount && attempts < 3) {
        await publish('AI 生成小节数量存在差异，等待用户决定', 75);
        const resolution = await askLeafAdjustment();
        if (resolution.option_id === 'accept') {
          leafWarning = `AI 生成小节目标为 ${targetLeafCount}，用户已接受当前 ${actualLeafCount} 个。`;
          break;
        }
        const customAnswer = resolution.option_id === 'custom' ? String(resolution.custom_answer || '').trim() : '';
        wordAdjustmentAttempts += 1;
        attempts += 1;
        await publish(
          customAnswer ? 'Agent 正在按用户自定义要求调整子目录' : 'Agent 正在调整子目录数量',
          78,
        );
        const adjustmentResult = await runStage({
          stage: 'leaf_adjustment',
          prompt: V2.createDirectLeafAdjustmentPrompt({
            targetLeafCount,
            actualLeafCount,
            noTechnicalScoreMode,
            originalOnly,
            customAnswer,
          }),
          outputFile: V2.OUTLINE_OUTPUT_FILE,
          files: [
            { path: V2.OUTLINE_OUTPUT_FILE, content: JSON.stringify(finalOutline, null, 2) },
            ...(!noTechnicalScoreMode ? [{ path: V2.SCORE_DIRECTORY_PLAN_FILE, content: JSON.stringify(scoreDirectoryPlan, null, 2) }] : []),
            ...(!noTechnicalScoreMode ? [techScoreFile()] : []),
            ...initialFiles,
            ...knowledgeFiles,
          ],
          schemas: baseJsonSchemas,
          validateOutput: baseStageValidator('leaf_adjustment'),
        });
        const outputs = resultValue(adjustmentResult);
        finalOutline = outputs[V2.OUTLINE_OUTPUT_FILE];
        knownNodeIds = V2.collectOutlineIds(finalOutline!.outline);
        if (!noTechnicalScoreMode) {
          scoreDirectoryPlan = V2.synchronizeScoreDirectoryPlan(scoreDirectoryPlan, finalOutline!.outline);
        }
        actualLeafCount = V2.countAiLeaves(finalOutline!.outline);
      }
      if (targetLeafCount !== null && actualLeafCount !== targetLeafCount && !leafWarning) {
        leafWarning = `AI 生成小节目标为 ${targetLeafCount}，经 ${wordAdjustmentAttempts} 次调整后保留当前 ${actualLeafCount} 个。`;
      }
    };

    if (requiresTechnicalDirectoryGeneration) {
      await setAgentStats({ status: 'running', phase: noTechnicalScoreMode ? 'children_generation' : 'score-planning', agent_connection: 'idle' });
      markPersistent({
        status: 'running',
        phase: noTechnicalScoreMode ? 'children_generation' : 'score-planning',
        agent_connection: 'idle',
      });
      if (noTechnicalScoreMode) {
        // 无评分项模式：直接生成子目录（不创建评分清单/映射）。
        const childrenResult = await runStage({
          stage: 'children_generation',
          prompt: V2.appendInlineInputFiles(
            V2.createNoTechnicalScoreChildrenPrompt({
              targetLeafCount,
              standaloneTechnical,
              originalOnly,
            }),
            [reviewFile()],
            initialFiles.filter((file) => !file.path.startsWith('参考知识库/')),
            V2.INLINE_STAGE_FILES_MAX_CHARS,
          ),
          outputFile: V2.OUTLINE_OUTPUT_FILE,
          files: [reviewFile(), ...initialFiles],
          schemas: baseJsonSchemas,
          validateOutput: baseStageValidator('children_generation'),
        });
        const outputs = resultValue(childrenResult);
        finalOutline = outputs[V2.OUTLINE_OUTPUT_FILE];
        knownNodeIds = V2.collectOutlineIds(finalOutline!.outline);
        actualLeafCount = V2.countAiLeaves(finalOutline!.outline);
      } else {
        // 有技术评分项：先做评分项结构化与目录规划。
        await publish('Agent 正在规划技术评分与目录映射', 45);
        const scoreResult = await runStage({
          stage: 'score-planning',
          prompt: V2.appendInlineInputFiles(
            V2.createScorePlanningPrompt({ standaloneTechnical }),
            [
              reviewFile(),
              techScoreFile(),
            ],
            initialFiles.filter((file) => file.path === '项目概述.md' || file.path === '原方案.md'),
            V2.INLINE_STAGE_FILES_MAX_CHARS,
          ),
          outputFile: V2.OUTLINE_OUTPUT_FILE,
          files: [
            reviewFile(),
            techScoreFile(),
            ...knowledgeFiles,
            ...initialFiles,
            { path: V2.TECHNICAL_SCORE_GROUPS_FILE, content: '' },
            { path: V2.SCORE_DIRECTORY_PLAN_FILE, content: '' },
          ],
          schemas: {
            ...baseJsonSchemas,
            [V2.OUTLINE_OUTPUT_FILE]: V2.OUTLINE_JSON_SCHEMA,
          },
          validateOutput: baseStageValidator('score-planning'),
        });
        const scoreOutputs = resultValue(scoreResult);
        confirmedOutline = scoreOutputs[V2.OUTLINE_OUTPUT_FILE].outline;
        knownNodeIds = V2.collectOutlineIds(confirmedOutline);
        technicalScoreGroups = scoreOutputs[V2.TECHNICAL_SCORE_GROUPS_FILE];
        scoreDirectoryPlan = V2.synchronizeScoreDirectoryPlan(
          scoreOutputs[V2.SCORE_DIRECTORY_PLAN_FILE],
          confirmedOutline,
        );
        technicalBranches = (scoreDirectoryPlan.branches || []).map((branch: any) => ({
          node_id: branch.node_id,
          node_title: branch.node_title,
        }));
        anchorNodeIds = new Set(technicalBranches.map((branch) => branch.node_id));
        allowRootChanges = scoreDirectoryPlan.allow_root_changes === true;
        fixedAiLeafCount = collectOutlineLeaves(confirmedOutline)
          .filter(({ item }: any) => item.content_mode === V2.AI_CONTENT_MODE && !anchorNodeIds.has(item.id))
          .length;
        if (standaloneTechnical) {
          const requestedLeafTarget = targetLeafCount;
          targetLeafCount = V2.enforceMinimumLeafTarget(
            targetLeafCount,
            fixedAiLeafCount,
            technicalBranches.length,
          );
          if (requestedLeafTarget !== null && targetLeafCount !== requestedLeafTarget) {
            await publish(`已按技术分支结构将 AI 生成叶子目标从 ${requestedLeafTarget} 调整为 ${targetLeafCount}`, 50);
          }
        }
        allocatedAiLeafCount = targetLeafCount === null ? null : targetLeafCount - fixedAiLeafCount;

        let allocations: Array<{ node_id: string; leaf_count?: number }>;
        if (allocatedAiLeafCount !== null && technicalBranches.length > 1) {
          await publish('技术方案目录已确认，Agent 正在分配 AI 生成小节', 50);
          const leafContextFile = {
            path: V2.LEAF_ALLOCATION_CONTEXT_FILE,
            content: JSON.stringify({
              mode: 'allocated',
              target_ai_leaf_count: targetLeafCount,
              fixed_ai_leaf_count: fixedAiLeafCount,
              allocatable_ai_leaf_count: allocatedAiLeafCount,
              technical_branches: technicalBranches,
            }, null, 2),
          };
          const allocationResult = await runStage({
            stage: 'leaf_allocation',
            prompt: V2.appendInlineInputFiles(
              V2.createLeafAllocationPrompt(),
              [
                { path: V2.OUTLINE_OUTPUT_FILE, content: JSON.stringify({ outline: confirmedOutline }, null, 2) },
                { path: V2.TECHNICAL_SCORE_GROUPS_FILE, content: JSON.stringify(technicalScoreGroups, null, 2) },
                { path: V2.SCORE_DIRECTORY_PLAN_FILE, content: JSON.stringify(scoreDirectoryPlan, null, 2) },
                leafContextFile,
              ],
              [],
              V2.INLINE_STAGE_FILES_MAX_CHARS,
            ),
            outputFile: V2.LEAF_ALLOCATION_FILE,
            files: [
              { path: V2.OUTLINE_OUTPUT_FILE, content: JSON.stringify({ outline: confirmedOutline }, null, 2) },
              { path: V2.TECHNICAL_SCORE_GROUPS_FILE, content: JSON.stringify(technicalScoreGroups, null, 2) },
              { path: V2.SCORE_DIRECTORY_PLAN_FILE, content: JSON.stringify(scoreDirectoryPlan, null, 2) },
              leafContextFile,
              { path: V2.LEAF_ALLOCATION_FILE, content: '' },
            ],
            schemas: baseJsonSchemas,
            validateOutput: baseStageValidator('leaf_allocation'),
          });
          const allocationOutputs = resultValue(allocationResult);
          allocations = allocationOutputs[V2.LEAF_ALLOCATION_FILE].allocations;
        } else {
          allocations = allocatedAiLeafCount === null
            ? technicalBranches.map((branch) => ({ node_id: branch.node_id }))
            : [{ node_id: technicalBranches[0].node_id, leaf_count: allocatedAiLeafCount }];
        }
        if (!finalOutline) {
          await continueWithChildrenGeneration(allocations);
        }
      }
    } else if (!finalOutline) {
      finalOutline = V2.buildFinalOutline({ outline: confirmedOutline }, knownNodeIds);
      actualLeafCount = V2.countAiLeaves(finalOutline.outline);
    }

    if (requiresTechnicalDirectoryGeneration && finalOutline) {
      // 无评分项分支或评分分支在进入流程前 finalOutline 尚未设置；这里统一在子目录结果出来后处理数量差异。
      await handleLeafCount();
      await continueWithOutlineReview();
    } else if (finalOutline) {
      // 所选目录不需要展开：仍按桌面流程跳过评分/子目录阶段，直接收尾。
      await publish('所选一级目录无需展开子目录', 95);
    }

    if (!finalOutline) throw new Error('目录生成未产生最终结果');

    // 锚点平铺：把同名正文挂载子叶子展开到父章节下，同时保留稳定 ID。
    if (inPlaceBodyAnchorIds.size && finalOutline.outline?.length) {
      finalOutline = {
        ...finalOutline,
        outline: V2.flattenInPlaceBodyAnchors(finalOutline.outline, inPlaceBodyAnchorIds),
      };
      knownNodeIds = V2.collectOutlineIds(finalOutline.outline);
      actualLeafCount = V2.countAiLeaves(finalOutline.outline);
      try {
        const persistentWorkspaceDir = getPersistentAgentTaskPaths(OUTLINE_AGENT_TASK_KEY).workspaceDir;
        if (fs.existsSync(persistentWorkspaceDir)) {
          fs.writeFileSync(
            path.join(persistentWorkspaceDir, V2.OUTLINE_OUTPUT_FILE),
            JSON.stringify(finalOutline, null, 2),
            'utf8',
          );
        }
      } catch {
        // 持久工作区同步失败不影响最终目录结果。
      }
    }

    // 模板抽取：串行到目录定稿之后；失败或跳过只清理模板，不影响目录保存。
    if (templateItems.length > 0) {
      const docxPaths = await store.listTenderSourceDocxRelativePaths(ctx.projectId);
      if (!docxPaths.length) {
        templateResult = { status: 'skipped', field_count: 0 };
        await publish('目录生成完成，当前无招标 Word 原件，已跳过投标模版提取', 97);
      } else {
        await publish('目录已定稿，正在抽取投标模版', 97);
        try {
          const bidTemplateService = makeBidTemplateService({ prisma: ctx.prisma });
          const result = await bidTemplateService.extractBidTemplate(ctx.projectId, {
            outlineOverride: selectedOutline,
            templateItems,
            requestJson: async (request: Record<string, unknown>) => ctx.aiService.requestJson(request),
            onProgress: (message, progress) => {
              void publish(
                `投标模版：${V2.formatProgressTitle(message)}`,
                Math.min(98, 88 + Math.round(Math.max(0, Math.min(100, progress)) * 0.1)),
              ).catch(() => undefined);
            },
            shouldCancel: () => Boolean(ctx.taskControl.signal?.aborted),
          });
          if (!hasBidTemplateFiles(ctx.projectId)) {
            throw new Error('投标模版提取任务已返回，但模版和字段清单不完整');
          }
          templateResult = { status: 'success', field_count: result.fieldCount };
        } catch (error) {
          if (ctx.taskControl.signal?.aborted) throw error;
          const message = error instanceof Error ? error.message : String(error);
          clearTemplate(ctx.projectId);
          templateResult = { status: 'error', field_count: 0, error: message };
          await publish(`投标模版提取失败：${message}。目录生成不受影响`, currentProgress);
        }
      }
    } else {
      templateResult = null;
    }

    const templateErrorMessage = templateResult?.status === 'error' ? templateResult.error || '未知错误' : '';
    const completionLog = templateResult?.status === 'error'
      ? `目录生成与审核完成；投标模版提取未能完成：${templateErrorMessage}`
      : templateResult?.status === 'skipped'
        ? `目录生成与审核完成，当前无招标 Word 原件`
        : templateResult?.status === 'success'
          ? `目录生成、审核与投标模版提取完成，共标记 ${templateResult.field_count || 0} 个字段`
          : requiresTechnicalDirectoryGeneration
            ? '目录生成与审核完成'
            : '所选一级目录整理完成';
    const finalLogs = [...logs, completionLog, ...(leafWarning ? [leafWarning] : [])];
    const finalStats: Record<string, any> = {
      ...(task.stats || {}),
      agent: agentStats,
      outline: {
        phase: 'done',
        current_leaf_count: actualLeafCount,
        target_leaf_count: targetLeafCount,
        leaf_counts_by_mode: V2.countLeavesByMode(finalOutline.outline),
        word_adjustment_attempts: wordAdjustmentAttempts,
        ...(leafWarning ? { word_adjustment_warning: leafWarning, word_adjustment_warning_kind: 'leaf-count' } : {}),
      },
      ...(templateItems.length > 0 ? {
        template_agent: {
          ...(task.stats?.template_agent || {}),
          task_key: OUTLINE_AGENT_TASK_KEY,
          run_id: `${task.task_id}-template`,
          status: templateResult?.status || 'skipped',
          phase: templateResult?.status === 'skipped' ? 'skipped' : templateResult?.status === 'error' ? 'failed' : 'completed',
          agent_connection: 'idle',
          field_count: templateResult?.field_count || 0,
          ...(templateResult?.error ? { error: templateResult.error } : {}),
        },
      } : { template_agent: undefined }),
    };
    const finalTaskPartial = {
      status: 'success',
      progress: 100,
      error: undefined,
      logs: finalLogs,
      stats: finalStats,
    };
    await flushUpdates();
    task = (await ctx.updateTask(finalTaskPartial)) as unknown as TaskLike;
    const webOutline = toWebOutline(finalOutline);
    const persistedPlan = await workspaceStore.updateTechnicalPlan({
      outlineData: { ...webOutline, project_overview: projectOverview },
      outlineWordControlSnapshot: buildOutlineWordControlSnapshot(webWordControlOptions, webOutline),
      outlineGenerationTask: task,
      contentGenerationTask: undefined,
      contentGenerationSections: {},
      contentGenerationPlans: {},
      contentGenerationRuntime: undefined,
    });
    await ctx.updateTask(finalTaskPartial, persistedPlan as unknown as boolean);
    markPersistent({
      status: 'success',
      phase: 'completed',
      agent_connection: 'idle',
      error: null,
      completed_at: new Date().toISOString(),
    });
    await setAgentStats({
      status: 'success',
      phase: 'completed',
      agent_connection: 'idle',
      error: null,
      completed_at: new Date().toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const aborted = Boolean(ctx.taskControl.signal?.aborted);
    const status = aborted ? 'interrupted' : 'error';
    try {
      await flushUpdates();
      markPersistent({
        status,
        agent_connection: 'idle',
        error: message,
      });
      await setAgentStats({ status, agent_connection: 'idle', error: message });
    } catch {
      // 失败收尾不再覆盖原始异常。
    }
    try {
      clearTemplate(ctx.projectId);
    } catch {
      // 模板目录清理失败不覆盖原始异常。
    }
    throw error;
  }
}

export const runOutlineGenerationV2Task: (ctx: TaskRunnerContext) => Promise<void> = runOutlineGenerationV2;
