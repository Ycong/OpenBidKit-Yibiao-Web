// 可行性研究报告项目工作区存储（Web 版，按 projectId 隔离）。
// 移植自桌面 feasibilityReportStore.cjs：状态与任务存 workspace/feasibility-report/state.json，
// 资料 Markdown 存 workspace/feasibility-report/sources/<id>.md。
// 与桌面差异：SQLite 多表 → 单个 JSON；AI 任务进度也持久化在同一 state 中，SSE 推送整份状态。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createWorkspacePaths } from '../document/paths';
import {
  EMPTY_PROJECT_INFO,
  FEASIBILITY_OUTLINE_TEMPLATES,
  FEASIBILITY_STEPS,
  TASK_FIELD_TYPES,
  TASK_FIELDS,
  type FeasibilityOutlineData,
  type FeasibilityOutlineItem,
  type FeasibilityOutlineSaveReason,
  type FeasibilityOutlineTemplate,
  type FeasibilityParsedSource,
  type FeasibilityProjectInfo,
  type FeasibilityProjectType,
  type FeasibilityReportState,
  type FeasibilityReportStep,
  type FeasibilitySourceFile,
  type FeasibilityTaskField,
  type FeasibilityTaskState,
  type FeasibilityTaskStatus,
} from './types';
import { isFeasibilityTaskActive } from './taskRegistry';
import { assignOutlineIds, clearOutlineContent, normalizeOutlineData, trimToThreeLevels } from './outline';

const DIR_NAME = 'feasibility-report';
const SOURCE_RELATIVE_DIR = 'feasibility-report/sources';
const STATE_FILE = 'state.json';
const ALL_TASK_FIELDS = [...TASK_FIELDS];
const STEPS = new Set<string>(FEASIBILITY_STEPS);
const TEMPLATES = new Set<string>(FEASIBILITY_OUTLINE_TEMPLATES);
const PROJECT_TYPES = new Set<string>(['government', 'enterprise']);
const TASK_STATUSES = new Set<string>(['running', 'pausing', 'paused', 'success', 'error']);
const SAVE_REASONS = new Set<string>(['sort', 'edit', 'delete', 'add-root', 'add-child', 'replace']);
const TASK_RESTART_PAUSED_LOG = '任务在服务重启或中断后已暂停，可点击“继续”从中断处恢复。';
const TASK_RESTART_ERROR = '任务在服务重启或中断后已终止，请重新开始。';

const stateChains = new Map<number, Promise<unknown>>();

/** 同一项目的状态读写串行化，避免任务更新与页面保存互相覆盖。 */
function withProjectLock<T>(projectId: number, run: () => Promise<T>): Promise<T> {
  const previous = stateChains.get(projectId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(run);
  stateChains.set(projectId, next.catch(() => undefined));
  return next;
}

function now(): string {
  return new Date().toISOString();
}

function feasibilityDir(projectId: number): string {
  return path.join(createWorkspacePaths(projectId).workspaceDir, DIR_NAME);
}

function statePath(projectId: number): string {
  return path.join(feasibilityDir(projectId), STATE_FILE);
}

function sourceRelativePath(id: string): string {
  return `${SOURCE_RELATIVE_DIR}/${id}.md`;
}

function sourceFilePath(projectId: number, relativePath: string): string {
  return createWorkspacePaths(projectId).resolve(String(relativePath || '').replace(/\\/g, '/'));
}

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await fs.rename(tmp, filePath);
}

export function defaultFeasibilityState(): FeasibilityReportState {
  return {
    step: 'materials',
    projectInfo: { ...EMPTY_PROJECT_INFO },
    sourceFiles: [],
    analysisMarkdown: '',
    outlineTemplate: 'government',
    targetWords: 30000,
    referenceDocumentIds: [],
    keyParametersMarkdown: '',
    outlineData: null,
  };
}

function normalizeStep(value: unknown): FeasibilityReportStep {
  return STEPS.has(String(value)) ? (value as FeasibilityReportStep) : 'materials';
}

function normalizeTemplate(value: unknown): FeasibilityOutlineTemplate {
  return TEMPLATES.has(String(value)) ? (value as FeasibilityOutlineTemplate) : 'government';
}

function normalizeTargetWords(value: unknown): number {
  const words = Math.round(Number(value) || 0);
  return words >= 1000 ? words : 30000;
}

export function normalizeProjectInfo(value: unknown): FeasibilityProjectInfo {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    projectName: String(source.projectName || '').trim(),
    projectType: PROJECT_TYPES.has(String(source.projectType)) ? (source.projectType as FeasibilityProjectType) : 'government',
    industry: String(source.industry || '').trim(),
    constructionUnit: String(source.constructionUnit || '').trim(),
    location: String(source.location || '').trim(),
    constructionContent: String(source.constructionContent || '').trim(),
    constructionPeriodYears: String(source.constructionPeriodYears || '').trim() || '2',
    operationPeriodYears: String(source.operationPeriodYears || '').trim() || '20',
    totalInvestment: String(source.totalInvestment || '').trim(),
    fundingSource: String(source.fundingSource || '').trim(),
  };
}

function normalizeDocumentIds(value: unknown): string[] {
  return [...new Set((Array.isArray(value) ? value : []).map((item) => String(item || '').trim()).filter(Boolean))];
}

function normalizeSaveReason(value: unknown): FeasibilityOutlineSaveReason {
  return SAVE_REASONS.has(String(value)) ? (value as FeasibilityOutlineSaveReason) : 'replace';
}

function normalizeStringMap(value: unknown): Map<string, string> {
  const map = new Map<string, string>();
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  for (const [from, to] of Object.entries(source)) {
    const fromId = String(from || '').trim();
    const toId = String(to || '').trim();
    if (fromId && toId) map.set(fromId, toId);
  }
  return map;
}

function normalizeStringSet(value: unknown): Set<string> {
  return new Set((Array.isArray(value) ? value : []).map((item) => String(item || '').trim()).filter(Boolean));
}

function normalizeSourceFiles(value: unknown): FeasibilitySourceFile[] {
  const rows = Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  const files: FeasibilitySourceFile[] = [];
  for (const raw of rows) {
    const item = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const id = String(item.id || '').trim();
    const markdownPath = String(item.markdownPath || '').replace(/\\/g, '/').trim();
    if (!id || !markdownPath || seen.has(id)) continue;
    seen.add(id);
    files.push({
      id,
      fileName: String(item.fileName || '未命名文件'),
      markdownPath,
      markdownChars: Math.max(0, Math.round(Number(item.markdownChars) || 0)),
      contentHash: String(item.contentHash || ''),
      parserLabel: item.parserLabel ? String(item.parserLabel) : null,
      importedAt: String(item.importedAt || now()),
    });
  }
  return files;
}

function normalizeTask(projectId: number, field: FeasibilityTaskField, value: unknown): FeasibilityTaskState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  const status: FeasibilityTaskStatus = TASK_STATUSES.has(String(source.status))
    ? (source.status as FeasibilityTaskStatus)
    : 'error';
  const logs = Array.isArray(source.logs) ? source.logs.map((item) => String(item || '')).filter(Boolean).slice(-200) : [];
  const task: FeasibilityTaskState = {
    task_id: String(source.task_id || `${TASK_FIELD_TYPES[field]}-${crypto.randomUUID()}`),
    type: TASK_FIELD_TYPES[field],
    status,
    progress: Math.max(0, Math.min(100, Math.round(Number(source.progress) || 0))),
    logs,
    started_at: String(source.started_at || now()),
    updated_at: String(source.updated_at || now()),
    ...(source.error ? { error: String(source.error) } : {}),
    ...(source.stats !== undefined ? { stats: source.stats } : {}),
    ...(source.pause_requested !== undefined ? { pause_requested: Boolean(source.pause_requested) } : {}),
  };
  // 进程重启/异常后，内存登记丢失：遗留的 running/pausing 不再可信。
  if ((task.status === 'running' || task.status === 'pausing') && !isFeasibilityTaskActive(projectId, field)) {
    if (field === 'contentTask') {
      task.status = 'paused';
      task.pause_requested = false;
      task.error = undefined;
      if (task.logs[task.logs.length - 1] !== TASK_RESTART_PAUSED_LOG) task.logs.push(TASK_RESTART_PAUSED_LOG);
    } else {
      task.status = 'error';
      task.error = TASK_RESTART_ERROR;
      task.pause_requested = false;
      if (task.logs[task.logs.length - 1] !== TASK_RESTART_ERROR) task.logs.push(TASK_RESTART_ERROR);
    }
  }
  return task;
}

export function normalizeFeasibilityState(raw: unknown, projectId: number): FeasibilityReportState {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const state: FeasibilityReportState = {
    step: normalizeStep(source.step),
    projectInfo: normalizeProjectInfo(source.projectInfo),
    sourceFiles: normalizeSourceFiles(source.sourceFiles),
    analysisMarkdown: String(source.analysisMarkdown || ''),
    outlineTemplate: normalizeTemplate(source.outlineTemplate),
    targetWords: normalizeTargetWords(source.targetWords),
    referenceDocumentIds: normalizeDocumentIds(source.referenceDocumentIds),
    keyParametersMarkdown: String(source.keyParametersMarkdown || ''),
    outlineData: normalizeOutlineData(source.outlineData),
  };
  for (const field of ALL_TASK_FIELDS) {
    const task = normalizeTask(projectId, field, source[field]);
    if (task) (state as unknown as Record<string, unknown>)[field] = task;
  }
  return state;
}

async function readStateRaw(projectId: number): Promise<FeasibilityReportState> {
  return normalizeFeasibilityState(await readJson<unknown>(statePath(projectId), {}), projectId);
}

export async function loadFeasibilityState(projectId: number): Promise<FeasibilityReportState> {
  return withProjectLock(projectId, () => readStateRaw(projectId));
}

/** 通用状态变更：读取→mutate→原子落盘，返回新状态。调用方不要嵌套调用（同项目会等待死锁）。 */
export async function updateFeasibilityState(
  projectId: number,
  mutate: (state: FeasibilityReportState) => void | Promise<void>,
): Promise<FeasibilityReportState> {
  return withProjectLock(projectId, async () => {
    const state = await readStateRaw(projectId);
    await mutate(state);
    await writeJsonAtomic(statePath(projectId), state);
    return state;
  });
}

function walkOutline(items: FeasibilityOutlineItem[] = [], visit: (item: FeasibilityOutlineItem) => void): void {
  for (const item of items) {
    visit(item);
    if (item.children?.length) walkOutline(item.children, visit);
  }
}

function mapOutlineItems(items: FeasibilityOutlineItem[] = [], mapper: (item: FeasibilityOutlineItem) => FeasibilityOutlineItem): FeasibilityOutlineItem[] {
  return (items || []).map((item) => {
    const next = mapper(item);
    if (item.children?.length) next.children = mapOutlineItems(item.children, mapper);
    return next;
  });
}

function clearTaskField(state: FeasibilityReportState, field: FeasibilityTaskField): void {
  delete (state as unknown as Record<string, unknown>)[field];
}

function clearDownstreamFromMaterials(state: FeasibilityReportState): void {
  state.analysisMarkdown = '';
  state.keyParametersMarkdown = '';
  state.outlineData = null;
  for (const field of ALL_TASK_FIELDS) clearTaskField(state, field);
}

function clearDownstreamFromAnalysis(state: FeasibilityReportState): void {
  state.keyParametersMarkdown = '';
  state.outlineData = null;
  for (const field of ['outlineTask', 'outlineAdjustmentTask', 'parametersTask', 'contentTask', 'humanWritingTask'] as FeasibilityTaskField[]) {
    clearTaskField(state, field);
  }
}

function clearDownstreamFromOutline(state: FeasibilityReportState): void {
  state.keyParametersMarkdown = '';
  for (const field of ['parametersTask', 'contentTask', 'humanWritingTask'] as FeasibilityTaskField[]) {
    clearTaskField(state, field);
  }
}

function clearDownstreamFromParameters(state: FeasibilityReportState): void {
  for (const field of ['contentTask', 'humanWritingTask'] as FeasibilityTaskField[]) {
    clearTaskField(state, field);
  }
  if (state.outlineData?.outline?.length) {
    state.outlineData = { ...state.outlineData, outline: clearOutlineContent(state.outlineData.outline) };
  }
}

function saveOutlineData(state: FeasibilityReportState, outlineData: Partial<FeasibilityOutlineData> | null | undefined): void {
  if (!outlineData?.outline?.length) {
    state.outlineData = null;
    return;
  }
  const normalized = normalizeOutlineData(outlineData);
  state.outlineData = normalized;
}

function assertContentUnlocked(state: FeasibilityReportState): void {
  const locked = [state.contentTask, state.humanWritingTask].some((task) => task && ['running', 'pausing', 'paused'].includes(task.status));
  if (locked) {
    throw new Error('正文生成或审校任务正在运行或已暂停，当前不能修改目录或手工改正文');
  }
}

function removeFilesAt(paths: string[]): void {
  void Promise.all(paths.map((filePath) => fs.rm(filePath, { force: true }).catch(() => undefined)));
}

const SOURCE_FILE_LIMIT = 200;

async function writeSourceFile(projectId: number, relativePath: string, markdown: string): Promise<void> {
  const filePath = sourceFilePath(projectId, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${markdown}\n`, 'utf8');
}

export async function updateStep(projectId: number, step: unknown): Promise<FeasibilityReportState> {
  return updateFeasibilityState(projectId, (state) => {
    state.step = normalizeStep(step);
  });
}

export async function saveProjectInfo(projectId: number, input: unknown, options: { clearDownstream?: boolean } = {}): Promise<FeasibilityReportState> {
  const next = normalizeProjectInfo(input);
  if (!next.projectName) throw new Error('请填写项目名称');
  return updateFeasibilityState(projectId, (state) => {
    state.projectInfo = next;
    if (options.clearDownstream) clearDownstreamFromMaterials(state);
  });
}

export async function saveAnalysis(projectId: number, markdown: unknown): Promise<FeasibilityReportState> {
  const analysisMarkdown = String(markdown || '').trim();
  return updateFeasibilityState(projectId, (state) => {
    state.analysisMarkdown = analysisMarkdown;
    clearDownstreamFromAnalysis(state);
  });
}

export async function saveOutlineConfig(projectId: number, payload: {
  outlineTemplate?: unknown;
  targetWords?: unknown;
  referenceDocumentIds?: unknown;
} = {}): Promise<FeasibilityReportState> {
  const outlineTemplate = normalizeTemplate(payload.outlineTemplate);
  const targetWords = normalizeTargetWords(payload.targetWords);
  const referenceDocumentIds = normalizeDocumentIds(payload.referenceDocumentIds);
  return updateFeasibilityState(projectId, (state) => {
    state.outlineTemplate = outlineTemplate;
    state.targetWords = targetWords;
    state.referenceDocumentIds = referenceDocumentIds;
  });
}

export function normalizeOutlineConfigInput(payload: {
  outlineTemplate?: unknown;
  targetWords?: unknown;
  referenceDocumentIds?: unknown;
} = {}) {
  return {
    outlineTemplate: normalizeTemplate(payload.outlineTemplate),
    targetWords: normalizeTargetWords(payload.targetWords),
    referenceDocumentIds: normalizeDocumentIds(payload.referenceDocumentIds),
  };
}

export async function saveOutline(projectId: number, payload: {
  outlineData?: FeasibilityOutlineData | null;
  reason?: unknown;
  idMap?: unknown;
  affectedNodeIds?: unknown;
} = {}): Promise<FeasibilityReportState> {
  const request = payload && typeof payload === 'object' ? payload : {};
  const reason = normalizeSaveReason(request.reason);
  const idMap = normalizeStringMap(request.idMap);
  const reverseMap = new Map<string, string>();
  for (const [oldId, newId] of idMap) reverseMap.set(newId, oldId);
  const affectedIds = normalizeStringSet(request.affectedNodeIds);
  return updateFeasibilityState(projectId, (state) => {
    assertContentUnlocked(state);
    if (reason === 'sort') {
      saveOutlineData(state, request.outlineData);
      return;
    }
    const clearAll = reason === 'replace';
    const snapshot = new Map<string, string>();
    walkOutline(state.outlineData?.outline || [], (item) => snapshot.set(item.id, String(item.content || '')));
    const requestOutline = (request.outlineData?.outline || []) as FeasibilityOutlineItem[];
    const mapped = mapOutlineItems(requestOutline, (item) => {
      const oldId = reverseMap.get(item.id) || item.id;
      const affected = clearAll || affectedIds.has(item.id) || affectedIds.has(oldId);
      const previous = snapshot.get(oldId) ?? snapshot.get(item.id);
      return {
        ...item,
        content: affected ? '' : (item.content || previous || ''),
      };
    });
    saveOutlineData(state, { ...(request.outlineData || {}), outline: mapped });
    clearDownstreamFromOutline(state);
  });
}

export async function saveKeyParameters(projectId: number, markdown: unknown): Promise<FeasibilityReportState> {
  const keyParametersMarkdown = String(markdown || '').trim();
  return updateFeasibilityState(projectId, (state) => {
    state.keyParametersMarkdown = keyParametersMarkdown;
    clearDownstreamFromParameters(state);
  });
}

export async function saveChapterContent(projectId: number, payload: { nodeId?: unknown; content?: unknown } = {}): Promise<FeasibilityReportState> {
  const nodeId = String(payload.nodeId || '').trim();
  if (!nodeId) throw new Error('缺少章节编号');
  return updateFeasibilityState(projectId, (state) => {
    assertContentUnlocked(state);
    let found = false;
    walkOutline(state.outlineData?.outline || [], (item) => {
      if (item.id === nodeId) {
        item.content = String(payload.content || '');
        found = true;
      }
    });
    if (!found) throw new Error('未找到要保存的章节');
  });
}

/** 导入解析后的资料文件：整批替换旧资料并清空下游（对齐桌面 importSourceDocuments）。 */
export async function importParsedSources(projectId: number, sources: FeasibilityParsedSource[]): Promise<FeasibilityReportState> {
  if (!Array.isArray(sources) || !sources.length) throw new Error('未导入文件');
  const timestamp = now();
  const nextFiles: FeasibilitySourceFile[] = sources.map((source) => {
    const id = crypto.randomUUID();
    const markdown = String(source.markdown || '').trim();
    return {
      id,
      fileName: String(source.fileName || '未命名文件'),
      markdownPath: sourceRelativePath(id),
      markdownChars: markdown.length,
      contentHash: crypto.createHash('sha1').update(markdown, 'utf8').digest('hex'),
      parserLabel: source.parserLabel ? String(source.parserLabel) : null,
      importedAt: timestamp,
    };
  });
  let oldPathsToRemove: string[] = [];
  const state = await updateFeasibilityState(projectId, async (current) => {
    for (let index = 0; index < nextFiles.length; index += 1) {
      await writeSourceFile(projectId, nextFiles[index].markdownPath, String(sources[index].markdown || '').trim());
    }
    oldPathsToRemove = current.sourceFiles
      .map((file) => sourceFilePath(projectId, file.markdownPath))
      .filter((filePath) => !nextFiles.some((next) => sourceFilePath(projectId, next.markdownPath) === filePath));
    current.sourceFiles = nextFiles;
    clearDownstreamFromMaterials(current);
  });
  removeFilesAt(oldPathsToRemove);
  return state;
}

export async function removeSourceDocument(projectId: number, sourceId: unknown): Promise<{ success: boolean; message: string; state: FeasibilityReportState }> {
  const id = String(sourceId || '').trim();
  let targetPath = '';
  let found = false;
  const state = await updateFeasibilityState(projectId, (current) => {
    const target = current.sourceFiles.find((file) => file.id === id);
    if (!target) return;
    found = true;
    targetPath = sourceFilePath(projectId, target.markdownPath);
    current.sourceFiles = current.sourceFiles.filter((file) => file.id !== id);
    clearDownstreamFromMaterials(current);
  });
  if (!found) return { success: false, message: '未找到要移除的资料', state };
  if (targetPath) removeFilesAt([targetPath]);
  return { success: true, message: '已移除资料', state };
}

export async function readSourceMarkdown(projectId: number, sourceId: unknown): Promise<string> {
  const state = await loadFeasibilityState(projectId);
  const file = state.sourceFiles.find((item) => item.id === String(sourceId || '').trim());
  if (!file) return '';
  try {
    return await fs.readFile(sourceFilePath(projectId, file.markdownPath), 'utf8');
  } catch {
    return '';
  }
}

export async function readCombinedSourceMarkdown(projectId: number): Promise<string> {
  const state = await loadFeasibilityState(projectId);
  const blocks: string[] = [];
  for (const file of state.sourceFiles.slice(0, SOURCE_FILE_LIMIT)) {
    let markdown = '';
    try {
      markdown = String(await fs.readFile(sourceFilePath(projectId, file.markdownPath), 'utf8') || '').trim();
    } catch {
      markdown = '';
    }
    if (markdown) blocks.push(`## ${file.fileName}\n\n${markdown}`);
  }
  return blocks.join('\n\n');
}

export async function clearFeasibilityReport(projectId: number): Promise<FeasibilityReportState> {
  let oldPaths: string[] = [];
  const state = await updateFeasibilityState(projectId, (current) => {
    oldPaths = current.sourceFiles.map((file) => sourceFilePath(projectId, file.markdownPath));
    for (const field of ALL_TASK_FIELDS) delete (current as unknown as Record<string, unknown>)[field];
    Object.assign(current, defaultFeasibilityState());
  });
  removeFilesAt(oldPaths);
  return state;
}

/** 任务结束/状态标记：把任务写回当前状态（由任务服务调用）。 */
export async function setTaskState(projectId: number, field: FeasibilityTaskField, task: FeasibilityTaskState | null, mutateState?: (state: FeasibilityReportState) => void): Promise<FeasibilityReportState> {
  return updateFeasibilityState(projectId, (state) => {
    if (task) (state as unknown as Record<string, unknown>)[field] = task;
    else clearTaskField(state, field);
    mutateState?.(state);
  });
}

export function currentStateTask(state: FeasibilityReportState, field: FeasibilityTaskField): FeasibilityTaskState | undefined {
  return (state as unknown as Record<string, unknown>)[field] as FeasibilityTaskState | undefined;
}

// 供测试/其他模块使用的纯助手（确保与桌面语义一致）。
export const __feasibilityStoreInternals = {
  normalizeFeasibilityState,
  assignOutlineIds,
  trimToThreeLevels,
};
