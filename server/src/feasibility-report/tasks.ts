// 可行性研究报告后台任务（移植自桌面 feasibilityReportTasks.cjs / feasibilityOutlineTask.cjs /
// feasibilityOutlineAdjustmentTask.cjs）。与桌面差异：
//  - 目录生成/调整用项目 AI JSON 请求替代 Electron Agent 文件工作区（同一提示原则与目录规范化）。
//  - 正文公共前缀不做预热（保留相同的提示内容顺序，不影响结果正确性）。
//  - 暂停在 AI 请求边界生效，不向请求队列发送 pauseQueueScope（已完成章节先落盘再暂停）。
import { splitUserTextByContextLimit } from '../document/userTextSplitter';
import { loadFeasibilityState, normalizeOutlineConfigInput } from './store';
import { buildOutlineForPrompt, collectLeaves, finalizeOutline, replaceLeafContent } from './outline';
import {
  analysisToMarkdown,
  buildAnalysisMergeSystemPrompt,
  buildAnalysisMergeUserInstruction,
  buildAnalysisSystemPrompt,
  buildAnalysisUserInstruction,
  buildContentSystemPrompt,
  buildContentWritingRules,
  buildHumanWritingSystemPrompt,
  buildOutlineAdjustmentSystemPrompt,
  buildOutlineAdjustmentUserPrompt,
  buildOutlineGenerationUserPrompt,
  buildOutlineSystemPrompt,
  buildParametersSystemPrompt,
  buildParametersUserInstruction,
  formatProjectInfo,
  renderOutlineForPrompt,
} from './prompts';
import {
  appendFeasibilityLog,
  startManagedFeasibilityTask,
  type ManagedTaskContext,
  type StartedManagedTask,
} from './taskManager';
import type { FeasibilityOutlineItem, FeasibilityReportState } from './types';

export interface FeasibilityAi {
  chat: (request: Record<string, unknown>) => Promise<string>;
  requestJson: (request: Record<string, unknown>) => Promise<unknown>;
}

export interface FeasibilityKnowledgeBase {
  getOutlineReferences?: (documentIds: unknown) => Promise<{ items: Array<{ id: string; title: string; resume: string }> }>;
  readItems?: (documentId: string) => Promise<Array<{ id: string; title: string; resume: string; content: string }>>;
}

export interface FeasibilityTaskDeps {
  ai: FeasibilityAi;
  aiConfig?: Record<string, unknown>;
  knowledgeBaseService?: FeasibilityKnowledgeBase;
}

export interface LightweightKnowledgeItem {
  id: string;
  title: string;
  resume: string;
}

interface KnowledgeContentItem {
  title: string;
  resume: string;
  content: string;
}

const PROTECTED_QUANTITY_PATTERN = /(?:\d+(?:\.\d+)?(?:\s*(?:-|～|~|至)\s*\d+(?:\.\d+)?)?\s*(?:亿元|万元|元|%|％|年|个月|月|日|天|小时|平方米|平方公里|亩|公里|米|千米|吨|千瓦时|千瓦|兆瓦|人|户|家|项|套|台|个|座|栋|层|次))/g;

export function stripMarkdownFence(value: unknown): string {
  return String(value || '').trim().replace(/^```(?:markdown)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

export function countProtectedWritingTokens(content: unknown): Map<string, number> {
  const source = String(content || '');
  const counts = new Map<string, number>();
  const quantities = source.match(PROTECTED_QUANTITY_PATTERN) || [];
  const markers = source.match(/【(?:待补充|待确认)】/g) || [];
  for (const token of [...quantities, ...markers]) {
    const normalized = token.replace(/\s+/g, ' ').trim();
    if (!normalized) continue;
    counts.set(normalized, (counts.get(normalized) || 0) + 1);
  }
  return counts;
}

export function findMissingProtectedTokens(original: unknown, revised: unknown): string[] {
  const originalCounts = countProtectedWritingTokens(original);
  const revisedCounts = countProtectedWritingTokens(revised);
  const missing: string[] = [];
  for (const [token, count] of originalCounts) {
    if ((revisedCounts.get(token) || 0) < count) missing.push(token);
  }
  return missing;
}

export function protectFacts(original: unknown, rewritten: unknown): string {
  const next = String(rewritten || '').trim();
  if (!next) return String(original || '');
  if (findMissingProtectedTokens(original, next).length) return String(original || '');
  return next;
}

export async function loadLightweightKnowledgeItems(
  knowledgeBaseService: FeasibilityKnowledgeBase | undefined,
  documentIds: unknown,
): Promise<LightweightKnowledgeItem[]> {
  if (!Array.isArray(documentIds) || !documentIds.length || !knowledgeBaseService?.getOutlineReferences) return [];
  try {
    const result = await knowledgeBaseService.getOutlineReferences(documentIds);
    return Array.isArray(result?.items)
      ? result.items
        .map((item) => ({
          id: String(item?.id || '').trim(),
          title: String(item?.title || '').trim(),
          resume: String(item?.resume || '').trim(),
        }))
        .filter((item) => item.id && item.title)
      : [];
  } catch {
    return [];
  }
}

export async function loadKnowledgeContentMap(
  knowledgeBaseService: FeasibilityKnowledgeBase | undefined,
  documentIds: unknown,
): Promise<Map<string, KnowledgeContentItem>> {
  const map = new Map<string, KnowledgeContentItem>();
  if (!knowledgeBaseService?.readItems || !Array.isArray(documentIds) || !documentIds.length) return map;
  let allowedIds: Set<string> | null = null;
  if (knowledgeBaseService.getOutlineReferences) {
    try {
      const refs = await knowledgeBaseService.getOutlineReferences(documentIds);
      allowedIds = new Set((refs?.items || []).map((item) => String(item.id || '').trim()).filter(Boolean));
    } catch {
      allowedIds = null;
    }
  }
  for (const documentId of documentIds.map((item) => String(item || '').trim()).filter(Boolean)) {
    let items: Array<{ id: string; title: string; resume: string; content: string }> = [];
    try {
      items = await knowledgeBaseService.readItems(documentId);
    } catch {
      continue;
    }
    for (const item of Array.isArray(items) ? items : []) {
      const itemId = String(item?.id || '').trim();
      const content = String(item?.content || '').trim();
      const referenceId = `${documentId}::${itemId}`;
      if (!itemId || !content) continue;
      if (allowedIds && !allowedIds.has(referenceId)) continue;
      map.set(referenceId, {
        title: String(item.title || ''),
        resume: String(item.resume || ''),
        content,
      });
    }
  }
  return map;
}

function scoreKnowledge(item: KnowledgeContentItem, chapter: FeasibilityOutlineItem): number {
  const query = `${chapter.title || ''}${chapter.description || ''}`;
  const target = `${item.title || ''}${item.resume || ''}`;
  const chars = [...new Set(query.replace(/[\s，。；：、（）()《》“”]/g, ''))];
  return chars.reduce((score, char) => score + (target.includes(char) ? 1 : 0), 0);
}

export function selectKnowledgeContents(chapter: FeasibilityOutlineItem, knowledgeMap: Map<string, KnowledgeContentItem>): string {
  const explicitIds = Array.isArray(chapter.knowledge_item_ids) ? chapter.knowledge_item_ids : [];
  const explicit = explicitIds.map((id) => knowledgeMap.get(id)).filter((item): item is KnowledgeContentItem => Boolean(item));
  const selected = explicit.length
    ? explicit
    : Array.from(knowledgeMap.values())
      .map((item) => ({ item, score: scoreKnowledge(item, chapter) }))
      .filter((entry) => entry.score > 1)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((entry) => entry.item);
  let used = 0;
  const blocks: string[] = [];
  for (const item of selected) {
    const block = `### ${item.title}\n\n${item.content}`.trim();
    if (used + block.length > 24000) break;
    blocks.push(block);
    used += block.length;
  }
  return blocks.join('\n\n');
}

function contentProgress(phase: string, completed: number, total: number): number {
  if (phase === 'done') return 100;
  const safeTotal = Math.max(total, 1);
  if (phase === 'human-writing') return Math.min(99, 70 + Math.round((completed / safeTotal) * 29));
  return Math.min(70, 5 + Math.round((completed / safeTotal) * 65));
}

function normalizeReviewedNodeIds(value: unknown): string[] {
  return Array.isArray(value) ? value.map((id) => String(id || '').trim()).filter(Boolean) : [];
}

function hasContent(item: FeasibilityOutlineItem): boolean {
  return Boolean(String(item?.content || '').trim());
}

function clearDownstreamFromOutlineTasks(state: FeasibilityReportState): void {
  state.keyParametersMarkdown = '';
  state.parametersTask = undefined;
  state.contentTask = undefined;
  state.humanWritingTask = undefined;
}

// ── 资料分析 ────────────────────────────────────────────────────────────────
export async function startAnalysisTask(projectId: number, deps: FeasibilityTaskDeps): Promise<StartedManagedTask> {
  return startManagedFeasibilityTask(
    projectId,
    'analysisTask',
    {
      initialLogs: [],
      validate: (state) => {
        if (!state.projectInfo?.projectName) throw new Error('请先填写项目名称');
      },
      initialState: (state) => {
        state.outlineData = null;
        state.keyParametersMarkdown = '';
        state.outlineTask = undefined;
        state.outlineAdjustmentTask = undefined;
        state.parametersTask = undefined;
        state.contentTask = undefined;
        state.humanWritingTask = undefined;
      },
    },
    async (ctx) => {
      const state = await loadFeasibilityState(projectId);
      const sources = String(await readSourcesForTask(projectId) || '').trim();
      let logs = [sources ? '开始分析项目资料。' : '未导入资料文件，仅根据项目参数分析。'];
      await ctx.update({ progress: 8, logs: [...logs] });
      const config = deps.aiConfig || {};
      const segments = splitUserTextByContextLimit(sources, config);
      const system = buildAnalysisSystemPrompt();
      const projectBlock = formatProjectInfo(state.projectInfo);

      const analyzeSegment = async (content: string, index: number, total: number) => {
        logs = [...logs, total > 1 ? `正在分析第 ${index}/${total} 段资料。` : '正在提取资料事实。'];
        await ctx.update({ progress: 12 + Math.round(((index - 1) / total) * 50), logs: [...logs] });
        const sourceBlock = String(content || '').trim() || '未导入资料文件';
        return deps.ai.requestJson({
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: `项目基础参数：\n${projectBlock}\n\n当前资料分段：${index}/${total}\n\n${sourceBlock}` },
            { role: 'user', content: buildAnalysisUserInstruction(index, total) },
          ],
          progressLabel: '可研资料分析',
          failureMessage: '资料分析结果不是有效 JSON',
          logTitle: total > 1 ? `可研资料分析-第${index}段` : '可研资料分析',
        });
      };

      let payload: unknown;
      if (segments.length <= 1) {
        payload = await analyzeSegment(segments[0] || sources, 1, 1);
      } else {
        const parts: unknown[] = [];
        for (let index = 0; index < segments.length; index += 1) {
          ctx.assertAlive();
          parts.push(await analyzeSegment(segments[index], index + 1, segments.length));
        }
        logs = [...logs, '正在合并分段分析结果。'];
        await ctx.update({ progress: 72, logs: [...logs] });
        payload = await deps.ai.requestJson({
          messages: [
            { role: 'system', content: buildAnalysisMergeSystemPrompt() },
            { role: 'user', content: `项目基础参数：\n${projectBlock}\n\n分段分析结果：\n${JSON.stringify(parts, null, 2)}` },
            { role: 'user', content: buildAnalysisMergeUserInstruction() },
          ],
          progressLabel: '可研资料分析合并',
          failureMessage: '合并分析结果不是有效 JSON',
          logTitle: '可研资料分析合并',
        });
      }
      ctx.assertAlive();
      const analysisMarkdown = analysisToMarkdown(payload as Record<string, unknown>);
      logs = [...logs, '资料分析完成。'];
      await ctx.success({ progress: 100, logs: [...logs] }, (next) => {
        next.analysisMarkdown = analysisMarkdown;
        next.outlineData = null;
        next.keyParametersMarkdown = '';
        next.outlineTask = undefined;
        next.outlineAdjustmentTask = undefined;
        next.parametersTask = undefined;
        next.contentTask = undefined;
        next.humanWritingTask = undefined;
      });
    },
  );
}

async function readSourcesForTask(projectId: number): Promise<string> {
  const { readCombinedSourceMarkdown } = await import('./store');
  return readCombinedSourceMarkdown(projectId);
}

// ── 报告目录生成 ────────────────────────────────────────────────────────────
export async function startOutlineTask(
  projectId: number,
  deps: FeasibilityTaskDeps,
  config?: { outlineTemplate?: unknown; targetWords?: unknown; referenceDocumentIds?: unknown },
): Promise<StartedManagedTask> {
  return startManagedFeasibilityTask(
    projectId,
    'outlineTask',
    {
      initialLogs: [],
      validate: (state) => {
        if (!String(state.analysisMarkdown || '').trim()) throw new Error('请先完成资料分析');
      },
      initialState: (state) => {
        if (config) {
          const normalized = normalizeOutlineConfigInput(config);
          state.outlineTemplate = normalized.outlineTemplate;
          state.targetWords = normalized.targetWords;
          state.referenceDocumentIds = normalized.referenceDocumentIds;
        }
        state.outlineData = null;
        state.keyParametersMarkdown = '';
        state.outlineAdjustmentTask = undefined;
        state.parametersTask = undefined;
        state.contentTask = undefined;
        state.humanWritingTask = undefined;
      },
    },
    async (ctx) => {
      const state = await loadFeasibilityState(projectId);
      let logs = ['开始生成报告目录。'];
      await ctx.update({ progress: 8, logs: [...logs] });
      const knowledgeItems = await loadLightweightKnowledgeItems(deps.knowledgeBaseService, state.referenceDocumentIds);
      const knowledgeCatalog = knowledgeItems.length ? JSON.stringify(knowledgeItems, null, 2) : '未选择知识库';
      logs = [...logs, knowledgeItems.length ? `已读取 ${knowledgeItems.length} 条知识库轻量条目。` : '本次未使用知识库条目。'];
      logs = [...logs, '正在准备目录生成材料。'];
      await ctx.update({ progress: 12, logs: [...logs] });
      logs = [...logs, '模型正在生成报告目录。'];
      await ctx.update({ progress: 22, logs: [...logs] });
      const payload = await deps.ai.requestJson({
        messages: [
          { role: 'system', content: `${buildOutlineSystemPrompt()} 只返回 JSON 对象，不要输出 Markdown 代码块。` },
          {
            role: 'user',
            content: buildOutlineGenerationUserPrompt({
              projectInfo: state.projectInfo,
              analysisMarkdown: state.analysisMarkdown,
              outlineTemplate: state.outlineTemplate,
              targetWords: state.targetWords,
              knowledgeCatalog,
            }),
          },
        ],
        progressLabel: '可研报告目录',
        failureMessage: '目录生成结果不是有效 JSON',
        logTitle: '可研报告目录',
      });
      ctx.assertAlive();
      const allowed = new Set(knowledgeItems.map((item) => item.id));
      const outline = finalizeOutline((payload as { outline?: unknown })?.outline, allowed);
      logs = [...logs, `已生成 ${outline.length} 个一级目录。`, '报告目录生成完成。'];
      await ctx.success({ progress: 100, logs: [...logs] }, (next) => {
        next.outlineData = {
          outline,
          project_name: state.projectInfo.projectName,
          project_overview: String(state.analysisMarkdown || '').slice(0, 400),
        };
        clearDownstreamFromOutlineTasks(next);
      });
    },
  );
}

// ── 目录 AI 调整 ────────────────────────────────────────────────────────────
export async function startOutlineAdjustmentTask(
  projectId: number,
  payload: { requirement?: unknown } | undefined,
  deps: FeasibilityTaskDeps,
): Promise<StartedManagedTask> {
  const requirement = String(payload?.requirement || '').trim();
  if (!requirement) throw new Error('调整要求不能为空');
  return startManagedFeasibilityTask(
    projectId,
    'outlineAdjustmentTask',
    {
      initialLogs: ['开始 AI 调整报告目录。'],
      validate: (state) => {
        if (!state.outlineData?.outline?.length) throw new Error('当前没有可调整的目录，请先完成报告目录生成');
      },
    },
    async (ctx) => {
      const state = await loadFeasibilityState(projectId);
      let logs = ['开始 AI 调整报告目录。'];
      await ctx.update({ progress: 10, logs: [...logs] });
      const knowledgeItems = await loadLightweightKnowledgeItems(deps.knowledgeBaseService, state.referenceDocumentIds);
      const payloadResult = await deps.ai.requestJson({
        messages: [
          { role: 'system', content: `${buildOutlineAdjustmentSystemPrompt()} 只返回 JSON 对象，不要输出 Markdown 代码块。` },
          {
            role: 'user',
            content: buildOutlineAdjustmentUserPrompt({
              requirement,
              outline: buildOutlineForPrompt(state.outlineData),
              targetWords: state.targetWords,
            }),
          },
        ],
        progressLabel: '可研报告目录调整',
        failureMessage: '目录调整结果不是有效 JSON',
        logTitle: '可研报告目录调整',
      });
      ctx.assertAlive();
      const result = (payloadResult && typeof payloadResult === 'object' ? payloadResult : {}) as { outline?: unknown; summary?: unknown };
      const outline = finalizeOutline(result.outline, new Set(knowledgeItems.map((item) => item.id)));
      const summary = String(result.summary || '').trim() || '报告目录已按要求调整完成。';
      logs = [...logs, '报告目录 AI 调整完成。'];
      const currentTask = ctx.currentTask();
      const previousStats = currentTask.stats && typeof currentTask.stats === 'object' ? currentTask.stats as Record<string, unknown> : {};
      await ctx.success(
        { progress: 100, logs: [...logs], stats: { ...previousStats, adjustment: { requirement, summary } } },
        (next) => {
          next.outlineData = {
            outline,
            project_name: state.outlineData?.project_name || state.projectInfo.projectName,
            ...(state.outlineData?.project_overview ? { project_overview: state.outlineData.project_overview } : {}),
          };
          clearDownstreamFromOutlineTasks(next);
        },
      );
    },
  );
}

// ── 关键参数 ────────────────────────────────────────────────────────────────
export async function startParametersTask(projectId: number, deps: FeasibilityTaskDeps): Promise<StartedManagedTask> {
  return startManagedFeasibilityTask(
    projectId,
    'parametersTask',
    {
      initialLogs: [],
      validate: (state) => {
        if (!state.outlineData?.outline?.length) throw new Error('请先生成报告目录');
      },
      initialState: (state) => {
        state.contentTask = undefined;
        state.humanWritingTask = undefined;
      },
    },
    async (ctx) => {
      const state = await loadFeasibilityState(projectId);
      let logs = ['正在提取可研报告关键参数与统一口径。'];
      await ctx.update({ progress: 12, logs: [...logs] });
      const knowledgeItems = await loadLightweightKnowledgeItems(deps.knowledgeBaseService, state.referenceDocumentIds);
      const markdown = await deps.ai.chat({
        messages: [
          { role: 'system', content: buildParametersSystemPrompt() },
          { role: 'user', content: `项目基础参数：\n${formatProjectInfo(state.projectInfo)}\n\n项目资料分析：\n${state.analysisMarkdown}` },
          { role: 'user', content: `报告目录：\n${renderOutlineForPrompt(state.outlineData?.outline || [])}` },
          { role: 'user', content: `知识库轻量条目：\n${knowledgeItems.length ? JSON.stringify(knowledgeItems, null, 2) : '未选择知识库'}` },
          { role: 'user', content: buildParametersUserInstruction() },
        ],
        logTitle: '可研关键参数',
      });
      ctx.assertAlive();
      logs = [...logs, '关键参数与编制口径生成完成，请人工核对待补充项。已清空旧正文。'];
      await ctx.success({ progress: 100, logs: [...logs] }, (next) => {
        next.keyParametersMarkdown = String(markdown || '').trim();
        if (state.outlineData?.outline?.length) {
          next.outlineData = { ...state.outlineData, outline: clearContentForTask(state.outlineData.outline) };
        }
        next.contentTask = undefined;
        next.humanWritingTask = undefined;
      });
    },
  );
}

function clearContentForTask(items: FeasibilityOutlineItem[]): FeasibilityOutlineItem[] {
  return (items || []).map((item) => ({
    ...item,
    content: '',
    children: item.children?.length ? clearContentForTask(item.children) : item.children,
  }));
}

// ── 正文生成（含自然化审校）─────────────────────────────────────────────────
function buildContentPrefixMessages(state: FeasibilityReportState): Array<{ role: string; content: string }> {
  return [
    { role: 'system', content: buildContentSystemPrompt() },
    { role: 'user', content: `项目基础参数：\n${formatProjectInfo(state.projectInfo)}` },
    { role: 'user', content: `项目资料分析：\n${state.analysisMarkdown}` },
    { role: 'user', content: `全文关键参数与编制口径：\n${state.keyParametersMarkdown}` },
    { role: 'user', content: buildContentWritingRules() },
  ];
}

function buildReviewPrefixMessages(state: FeasibilityReportState): Array<{ role: string; content: string }> {
  return [
    { role: 'system', content: buildHumanWritingSystemPrompt() },
    { role: 'user', content: `项目基础参数：\n${formatProjectInfo(state.projectInfo)}` },
    { role: 'user', content: `全文关键参数与编制口径：\n${state.keyParametersMarkdown}` },
  ];
}

async function generateLeafContent(input: {
  ai: FeasibilityAi;
  state: FeasibilityReportState;
  leaf: FeasibilityOutlineItem & { trail?: string[] };
  knowledge: string;
  targetWords: number;
}): Promise<string> {
  const chapterPath = (input.leaf.trail || []).join(' > ');
  const messages: Array<{ role: string; content: string }> = [
    ...buildContentPrefixMessages(input.state),
    {
      role: 'user',
      content: `当前章节路径：${chapterPath}\n章节写作重点：${input.leaf.description || '围绕章节标题展开充分论证。'}\n参考目标字数：约 ${input.targetWords} 字。`,
    },
  ];
  if (input.knowledge) {
    messages.push({
      role: 'user',
      content: `可吸收的知识库素材如下。请改写到本项目语境，不要提及“知识库”“历史文档”或资料来源：\n\n${input.knowledge}`,
    });
  }
  const response = await input.ai.chat({ messages, logTitle: `可研正文-${input.leaf.title}` });
  return stripMarkdownFence(response);
}

async function rewriteLeafContent(input: {
  ai: FeasibilityAi;
  state: FeasibilityReportState;
  leaf: FeasibilityOutlineItem & { trail?: string[] };
}): Promise<string> {
  const chapterPath = (input.leaf.trail || []).join(' > ');
  const rewritten = await input.ai.chat({
    messages: [
      ...buildReviewPrefixMessages(input.state),
      {
        role: 'user',
        content: `当前章节路径：${chapterPath}\n\n请只审校下面的已有正文。不得输出章节标题，不得补写资料中不存在的事实。\n\n${input.leaf.content || ''}`,
      },
    ],
    logTitle: `可研审校-${input.leaf.title}`,
  });
  return protectFacts(input.leaf.content, stripMarkdownFence(rewritten));
}

export async function startContentTask(
  projectId: number,
  payload: { onlyMissing?: unknown; resume?: unknown } | undefined,
  deps: FeasibilityTaskDeps,
): Promise<StartedManagedTask> {
  const resume = Boolean(payload?.onlyMissing || payload?.resume);
  return startManagedFeasibilityTask(
    projectId,
    'contentTask',
    {
      initialLogs: [],
      allowPausedContent: resume,
      validate: (state) => {
        if (!state.outlineData?.outline?.length) throw new Error('请先生成报告目录');
        if (!String(state.keyParametersMarkdown || '').trim()) throw new Error('请先生成关键参数');
      },
      initialState: (state) => {
        if (!resume) {
          state.humanWritingTask = undefined;
          if (state.outlineData?.outline?.length) {
            state.outlineData = { ...state.outlineData, outline: clearContentForTask(state.outlineData.outline) };
          }
        }
      },
    },
    async (ctx, previousState) => {
      const state = await loadFeasibilityState(projectId);
      if (!state.outlineData?.outline?.length) throw new Error('请先生成报告目录');
      if (!String(state.keyParametersMarkdown || '').trim()) throw new Error('请先生成关键参数');
      const previousTask = resume ? previousState.contentTask : undefined;
      const previousStats = (previousTask?.stats && typeof previousTask.stats === 'object' ? previousTask.stats : {}) as Record<string, unknown>;
      let phase = previousStats.phase === 'human-writing' && resume ? 'human-writing' : 'generating';
      let reviewedNodeIds = resume ? normalizeReviewedNodeIds(previousStats.reviewedNodeIds) : [];
      let outline = state.outlineData.outline;
      let logs = resume && Array.isArray(previousTask?.logs) ? [...previousTask!.logs!] : [];
      let lastProgress = resume ? Math.max(0, Number(previousTask?.progress || 0) || 0) : 0;
      const knowledgeMap = await loadKnowledgeContentMap(deps.knowledgeBaseService, state.referenceDocumentIds);
      const perLeafWords = Math.max(600, Math.round((state.targetWords || 30000) / Math.max(collectLeaves(outline).length, 1)));
      const leaves = () => collectLeaves(outline);
      const statsSnapshot = () => ({ phase, reviewedNodeIds: [...reviewedNodeIds] });
      const patchState = (next: FeasibilityReportState) => {
        next.outlineData = { ...state.outlineData!, outline };
      };
      const shouldPause = () => ctx.isPauseRequested();

      const persistPaused = async (message: string): Promise<void> => {
        logs = [...logs, message];
        await ctx.pause(
          {
            progress: lastProgress || contentProgress(phase, 0, 1),
            logs: [...logs],
            stats: statsSnapshot(),
            pause_requested: false,
          },
          patchState,
        );
      };

      if (phase !== 'human-writing') {
        const targets = resume ? leaves().filter((item) => !hasContent(item)) : leaves();
        if (!logs.length) {
          logs = [resume && targets.length
            ? `补充生成 ${targets.length} 个未完成章节。`
            : targets.length
              ? `开始生成 ${targets.length} 个章节正文。`
              : '没有需要生成的章节，进入自然化审校。'];
        } else if (targets.length) {
          logs = [...logs, resume ? `继续生成 ${targets.length} 个未完成章节。` : `开始生成 ${targets.length} 个章节正文。`];
        }
        lastProgress = contentProgress('generating', 0, targets.length || 1);
        await ctx.update({ progress: lastProgress, logs: [...logs], stats: statsSnapshot() });
        if (shouldPause()) {
          await persistPaused('正文生成已暂停，可稍后继续。');
          return;
        }
        for (let index = 0; index < targets.length; index += 1) {
          ctx.assertAlive();
          if (shouldPause()) {
            await persistPaused('正文生成已暂停，可稍后继续。');
            return;
          }
          const leaf = targets[index];
          logs = [...logs, `正在撰写：${leaf.title}`];
          lastProgress = contentProgress('generating', index, targets.length);
          await ctx.update({ progress: lastProgress, logs: [...logs], stats: statsSnapshot() });
          const content = String(await generateLeafContent({
            ai: deps.ai,
            state,
            leaf,
            knowledge: selectKnowledgeContents(leaf, knowledgeMap),
            targetWords: perLeafWords,
          }) || '').trim();
          ctx.assertAlive();
          outline = replaceLeafContent(outline, leaf.id, content);
          lastProgress = contentProgress('generating', index + 1, targets.length);
          await ctx.update({ progress: lastProgress, logs: [...logs], stats: statsSnapshot() }, patchState);
          if (shouldPause()) {
            await persistPaused('正文生成已暂停，可稍后继续。');
            return;
          }
        }
        logs = [...logs, targets.length ? '正文生成完成，开始自然化审校。' : '开始自然化审校。'];
        phase = 'human-writing';
        lastProgress = contentProgress('human-writing', 0, Math.max(leaves().filter(hasContent).length, 1));
        await ctx.update({ progress: lastProgress, logs: [...logs], stats: statsSnapshot() }, patchState);
      } else {
        logs = [...logs, '继续自然化审校。'];
      }

      const reviewTargets = leaves().filter(hasContent).filter((item) => !reviewedNodeIds.includes(item.id));
      lastProgress = contentProgress('human-writing', reviewedNodeIds.length, Math.max(reviewTargets.length + reviewedNodeIds.length, 1));
      await ctx.update({ progress: lastProgress, logs: [...logs], stats: statsSnapshot() });
      if (shouldPause()) {
        await persistPaused('自然化审校已暂停，可稍后继续。');
        return;
      }
      const reviewTotal = reviewTargets.length + reviewedNodeIds.length;
      for (let index = 0; index < reviewTargets.length; index += 1) {
        ctx.assertAlive();
        if (shouldPause()) {
          await persistPaused('自然化审校已暂停，可稍后继续。');
          return;
        }
        const leaf = reviewTargets[index];
        logs = [...logs, `正在审校：${leaf.title}`];
        lastProgress = contentProgress('human-writing', reviewedNodeIds.length, Math.max(reviewTotal, 1));
        await ctx.update({ progress: lastProgress, logs: [...logs], stats: statsSnapshot() });
        const currentLeaf = collectLeaves(outline).find((item) => item.id === leaf.id) || leaf;
        const rewritten = await rewriteLeafContent({ ai: deps.ai, state, leaf: currentLeaf });
        ctx.assertAlive();
        outline = replaceLeafContent(outline, leaf.id, rewritten);
        reviewedNodeIds = [...reviewedNodeIds, leaf.id];
        lastProgress = contentProgress('human-writing', reviewedNodeIds.length, Math.max(reviewTotal, 1));
        await ctx.update({ progress: lastProgress, logs: [...logs], stats: statsSnapshot() }, patchState);
        if (shouldPause()) {
          await persistPaused('自然化审校已暂停，可稍后继续。');
          return;
        }
      }

      phase = 'done';
      logs = [...logs, reviewTargets.length || reviewedNodeIds.length ? '自然化审校完成。' : '没有需要审校的章节。'];
      await ctx.success({ progress: 100, logs: [...logs], stats: statsSnapshot(), pause_requested: false }, patchState);
    },
  );
}

// ── 独立自然化审校（对齐桌面 startFeasibilityHumanWriting；不提供暂停）──────
export async function startHumanWritingTask(projectId: number, deps: FeasibilityTaskDeps): Promise<StartedManagedTask> {
  return startManagedFeasibilityTask(
    projectId,
    'humanWritingTask',
    {
      initialLogs: [],
      validate: (state) => {
        if (!state.outlineData?.outline?.some((item) => collectLeaves([item]).some(hasContent))) {
          throw new Error('请先生成正文，再进行自然化审校');
        }
      },
    },
    async (ctx) => {
      const state = await loadFeasibilityState(projectId);
      const leaves = collectLeaves(state.outlineData?.outline || []).filter(hasContent);
      if (!leaves.length) throw new Error('请先生成正文，再进行自然化审校');
      let outline = state.outlineData!.outline;
      let logs = [`开始审校 ${leaves.length} 个已生成章节。`];
      await ctx.update({ progress: 6, logs: [...logs] });
      for (let index = 0; index < leaves.length; index += 1) {
        ctx.assertAlive();
        const leaf = leaves[index];
        logs = [...logs, `正在审校：${leaf.title}`];
        await ctx.update({ progress: Math.round((index / leaves.length) * 90), logs: [...logs] });
        const rewritten = await rewriteLeafContent({ ai: deps.ai, state, leaf });
        ctx.assertAlive();
        outline = replaceLeafContent(outline, leaf.id, rewritten);
        await ctx.update(
          { progress: Math.round(((index + 1) / leaves.length) * 90), logs: [...logs] },
          (next) => { next.outlineData = { ...state.outlineData!, outline }; },
        );
      }
      logs = [...logs, '自然化审校完成。'];
      await ctx.success({ progress: 100, logs: [...logs] }, (next) => {
        next.outlineData = { ...state.outlineData!, outline };
      });
    },
  );
}

export async function runFeasibilityAnalysisTask(projectId: number, deps: FeasibilityTaskDeps): Promise<void> {
  await (await startAnalysisTask(projectId, deps)).done;
}

export async function runFeasibilityOutlineTask(projectId: number, deps: FeasibilityTaskDeps): Promise<void> {
  await (await startOutlineTask(projectId, deps)).done;
}

export async function runFeasibilityOutlineAdjustmentTask(projectId: number, requirement: string, deps: FeasibilityTaskDeps): Promise<void> {
  await (await startOutlineAdjustmentTask(projectId, { requirement }, deps)).done;
}

export async function runFeasibilityParametersTask(projectId: number, deps: FeasibilityTaskDeps): Promise<void> {
  await (await startParametersTask(projectId, deps)).done;
}

export async function runFeasibilityContentTask(projectId: number, payload: { onlyMissing?: unknown; resume?: unknown }, deps: FeasibilityTaskDeps): Promise<void> {
  await (await startContentTask(projectId, payload, deps)).done;
}

export async function runFeasibilityHumanWritingTask(projectId: number, deps: FeasibilityTaskDeps): Promise<void> {
  await (await startHumanWritingTask(projectId, deps)).done;
}

// 供测试/外部使用的小导出。
export { contentProgress, clearContentForTask, hasContent, appendFeasibilityLog };
