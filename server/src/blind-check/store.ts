// 暗标合规检查的项目工作区存储（Web 版，按项目隔离）。
// 对应桌面 blindCheckStore.cjs：状态、上传副本、结果与修复副本落在 <workspace>/blind-check/ 下。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createWorkspacePaths } from '../document/paths';
import {
  DEFAULT_FIX_RULES,
  DEFAULT_PRESET_ID,
  findBuiltinPreset,
  listBuiltinPresets,
  normalizeFixRules,
  normalizeProfile,
} from './presets';
import { buildIssueList, reviewForResult } from './review';
import type {
  BlindCheckCategory,
  BlindCheckFile,
  BlindCheckFixResultState,
  BlindCheckPreset,
  BlindCheckPresetSource,
  BlindCheckProfile,
  BlindCheckResultState,
  BlindCheckReviewState,
  BlindCheckStep,
  BlindCheckTaskState,
  BlindCheckWorkspaceState,
} from './types';
import { isBlindCheckTaskActive, type BlindCheckTaskField } from './taskRegistry';

const DIR_NAME = 'blind-check';
const STATE_FILE = 'state.json';
const PRESETS_FILE = 'presets.json';
const STEPS: BlindCheckStep[] = ['upload', 'preset', 'results', 'fix'];
const PRESET_TABS = ['page', 'body', 'headings', 'table', 'privacy', 'source'] as const;
const RESULT_TABS = ['all', 'privacy', 'structure', 'page', 'paragraph', 'font', 'text', 'table', 'consistency', 'image', 'other'] as const;

interface PersistedState {
  step: BlindCheckStep;
  presetId: string;
  presetTab: (typeof PRESET_TABS)[number];
  resultTab: (typeof RESULT_TABS)[number];
  useCredentialWords: boolean;
  aiReviewEnabled: boolean;
  fixAiEnabled: boolean;
  file: BlindCheckFile | null;
  sourcePath: string | null;
  contentHash: string | null;
  result: BlindCheckResultState | null;
  review: BlindCheckReviewState | null;
  fixRules: string[];
  fixResult: BlindCheckFixResultState | null;
  checkTask?: BlindCheckTaskState | null;
  reviewTask?: BlindCheckTaskState | null;
  fixTask?: BlindCheckTaskState | null;
  extractionTask?: BlindCheckTaskState | null;
}

interface PersistedPresets {
  presets: BlindCheckPreset[];
}

/** 返回给前端的项目状态：桌面工作区状态字段 + Web 现算的输入签名与失效标记。 */
export interface BlindCheckWebState extends BlindCheckWorkspaceState {
  currentSignature: string | null;
  resultStale: boolean;
  fixStale: boolean;
  fixedDocumentAvailable: boolean;
}

export interface BlindCheckInput {
  workspaceDir: string;
  source: string;
  sourcePath: string;
  fileName: string;
  file: BlindCheckFile;
  preset: BlindCheckPreset;
  presetName: string;
  profile: BlindCheckProfile;
  sensitiveWords: Array<{ text: string; source: string }>;
  signature: string;
}

export interface BlindCheckCredentialWord {
  label: string;
  value: string;
}

let credentialWordsResolver: ((projectId: number) => Promise<BlindCheckCredentialWord[]>) | null = null;

/** 注入当前项目的资信库企业信息读取器；由路由配置，store 自身不依赖 Prisma。 */
export function setCredentialWordsResolver(resolver: ((projectId: number) => Promise<BlindCheckCredentialWord[]>) | null): void {
  credentialWordsResolver = resolver;
}

export async function listCredentialWords(projectId: number): Promise<BlindCheckCredentialWord[]> {
  if (!credentialWordsResolver) return [];
  try {
    return await credentialWordsResolver(projectId);
  } catch {
    return [];
  }
}

function now(): string {
  return new Date().toISOString();
}

function blindCheckDir(projectId: number): string {
  return path.join(createWorkspacePaths(projectId).workspaceDir, DIR_NAME);
}

function statePath(projectId: number): string {
  return path.join(blindCheckDir(projectId), STATE_FILE);
}

function presetsPath(projectId: number): string {
  return path.join(blindCheckDir(projectId), PRESETS_FILE);
}

function sourceDir(projectId: number): string {
  return path.join(blindCheckDir(projectId), 'source');
}

function fixedDir(projectId: number): string {
  return path.join(blindCheckDir(projectId), 'fixed');
}

function tenderDir(projectId: number): string {
  return path.join(blindCheckDir(projectId), 'tenders');
}

function tenderPath(projectId: number, presetId: string): string {
  return path.join(tenderDir(projectId), `${String(presetId).replace(/[^a-zA-Z0-9_-]/g, '_')}.md`);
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

function defaultState(): PersistedState {
  return {
    step: 'upload',
    presetId: DEFAULT_PRESET_ID,
    presetTab: 'page',
    resultTab: 'all',
    useCredentialWords: false,
    aiReviewEnabled: false,
    fixAiEnabled: true,
    file: null,
    sourcePath: null,
    contentHash: null,
    result: null,
    review: null,
    fixRules: [...DEFAULT_FIX_RULES],
    fixResult: null,
    checkTask: null,
    reviewTask: null,
    fixTask: null,
    extractionTask: null,
  };
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback;
}

function normalizePersistedState(raw: unknown): PersistedState {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const defaults = defaultState();
  return {
    step: pick(source.step, STEPS, defaults.step),
    presetId: typeof source.presetId === 'string' && source.presetId ? source.presetId : defaults.presetId,
    presetTab: pick(source.presetTab, PRESET_TABS, defaults.presetTab),
    resultTab: pick(source.resultTab, RESULT_TABS, defaults.resultTab),
    useCredentialWords: typeof source.useCredentialWords === 'boolean' ? source.useCredentialWords : defaults.useCredentialWords,
    aiReviewEnabled: typeof source.aiReviewEnabled === 'boolean' ? source.aiReviewEnabled : defaults.aiReviewEnabled,
    fixAiEnabled: typeof source.fixAiEnabled === 'boolean' ? source.fixAiEnabled : defaults.fixAiEnabled,
    file: source.file && typeof source.file === 'object' ? (source.file as BlindCheckFile) : null,
    sourcePath: typeof source.sourcePath === 'string' ? source.sourcePath : null,
    contentHash: typeof source.contentHash === 'string' ? source.contentHash : null,
    result: source.result && typeof source.result === 'object' ? (source.result as BlindCheckResultState) : null,
    review: source.review && typeof source.review === 'object' ? (source.review as BlindCheckReviewState) : null,
    fixRules: normalizeFixRules(source.fixRules),
    fixResult: source.fixResult && typeof source.fixResult === 'object' ? (source.fixResult as BlindCheckFixResultState) : null,
    checkTask: normalizeTaskState(source.checkTask),
    reviewTask: normalizeTaskState(source.reviewTask),
    fixTask: normalizeTaskState(source.fixTask),
    extractionTask: normalizeTaskState(source.extractionTask),
  };
}

function normalizeTaskState(raw: unknown): BlindCheckTaskState | null {
  if (!raw || typeof raw !== 'object') return null;
  const task = raw as Partial<BlindCheckTaskState>;
  if (!task.task_id || !task.type || (task.status !== 'running' && task.status !== 'success' && task.status !== 'error')) return null;
  return {
    task_id: String(task.task_id),
    type: String(task.type),
    status: task.status,
    progress: Math.max(0, Math.min(100, Number.isFinite(Number(task.progress)) ? Math.round(Number(task.progress)) : 0)),
    logs: Array.isArray(task.logs) ? task.logs.map((item) => String(item)).slice(-200) : [],
    started_at: String(task.started_at || ''),
    updated_at: String(task.updated_at || task.started_at || ''),
    ...(task.error ? { error: String(task.error) } : {}),
    ...(task.stats && typeof task.stats === 'object' ? { stats: task.stats } : {}),
  };
}

function taskForState(projectId: number, field: BlindCheckTaskField, task: BlindCheckTaskState | null | undefined): BlindCheckTaskState | undefined {
  if (!task) return undefined;
  if (task.status === 'running' && !isBlindCheckTaskActive(projectId, field)) {
    const message = '任务已中断，请重新运行。';
    return {
      ...task,
      status: 'error',
      error: message,
      logs: [...task.logs, message].slice(-200),
      updated_at: new Date().toISOString(),
    };
  }
  return task;
}

async function readState(projectId: number): Promise<PersistedState> {
  return normalizePersistedState(await readJson<unknown>(statePath(projectId), {}));
}

async function writeState(projectId: number, state: PersistedState): Promise<void> {
  await writeJsonAtomic(statePath(projectId), state);
}

async function readCustomPresets(projectId: number): Promise<BlindCheckPreset[]> {
  const parsed = await readJson<PersistedPresets | null>(presetsPath(projectId), null);
  if (!parsed || !Array.isArray(parsed.presets)) return [];
  return parsed.presets
    .filter((preset) => preset && typeof preset.id === 'string' && !preset.builtin)
    .map((preset) => ({
      id: preset.id,
      name: String(preset.name || '未命名预设').slice(0, 30),
      description: String(preset.description || ''),
      builtin: false,
      profile: normalizeProfile(preset.profile),
      ...(preset.source && typeof preset.source === 'object' ? { source: preset.source as BlindCheckPresetSource } : {}),
    }));
}

async function writeCustomPresets(projectId: number, presets: BlindCheckPreset[]): Promise<void> {
  await writeJsonAtomic(presetsPath(projectId), { presets });
}

export async function listPresets(projectId: number): Promise<BlindCheckPreset[]> {
  return [...listBuiltinPresets(), ...(await readCustomPresets(projectId))];
}

async function resolvePreset(projectId: number, presetId: string): Promise<BlindCheckPreset> {
  const builtin = findBuiltinPreset(presetId);
  if (builtin) return builtin;
  const custom = (await readCustomPresets(projectId)).find((preset) => preset.id === presetId);
  return custom || findBuiltinPreset(DEFAULT_PRESET_ID)!;
}

async function sensitiveWordsFor(profile: BlindCheckProfile, useCredentialWords: boolean, projectId: number): Promise<Array<{ text: string; source: string }>> {
  const result: Array<{ text: string; source: string }> = [];
  for (const text of profile.privacy.keywords || []) {
    if (String(text || '').trim()) result.push({ text: String(text).trim(), source: 'custom' });
  }
  if (useCredentialWords) {
    const credentialWords = await listCredentialWords(projectId);
    for (const item of credentialWords) {
      const text = item.value;
      if (String(text || '').trim()) result.push({ text: String(text).trim(), source: 'credential' });
    }
  }
  return result;
}

function signatureFor(contentHash: string | null, preset: BlindCheckPreset, sensitiveWords: Array<{ text: string; source: string }>): string | null {
  if (!contentHash) return null;
  return crypto
    .createHash('sha1')
    .update(contentHash)
    .update('\0').update(preset.id)
    .update('\0').update(JSON.stringify(preset.profile))
    .update('\0').update(JSON.stringify(sensitiveWords))
    .digest('hex');
}

export async function prepareInput(projectId: number): Promise<BlindCheckInput> {
  const state = await readState(projectId);
  if (!state.file || !state.sourcePath || !state.contentHash) {
    throw new Error('请先选择要检查的投标文件');
  }
  const preset = await resolvePreset(projectId, state.presetId);
  const paths = createWorkspacePaths(projectId);
  const sourcePath = paths.resolve(state.sourcePath);
  const fileName = state.file.fileName;
  const sensitiveWords = await sensitiveWordsFor(preset.profile, state.useCredentialWords, projectId);
  const signature = signatureFor(state.contentHash, preset, sensitiveWords);
  if (!signature) throw new Error('待检文件缺少内容签名，请重新选择文件');
  return {
    workspaceDir: paths.workspaceDir,
    source: state.sourcePath,
    sourcePath,
    fileName,
    file: state.file,
    preset,
    presetName: preset.name,
    profile: preset.profile,
    sensitiveWords,
    signature,
  };
}

export async function currentSignature(projectId: number): Promise<string | null> {
  const state = await readState(projectId);
  if (!state.contentHash) return null;
  const preset = await resolvePreset(projectId, state.presetId);
  const sensitiveWords = await sensitiveWordsFor(preset.profile, state.useCredentialWords, projectId);
  return signatureFor(state.contentHash, preset, sensitiveWords);
}

async function stateToWorkspace(projectId: number, state: PersistedState): Promise<BlindCheckWebState> {
  const preset = await resolvePreset(projectId, state.presetId);
  const sensitiveWords = await sensitiveWordsFor(preset.profile, state.useCredentialWords, projectId);
  const currentSignature = signatureFor(state.contentHash, preset, sensitiveWords);
  const result = state.result || { status: 'idle', groups: [] };
  const fixResult = state.fixResult || { status: 'idle', groups: [] };
  const resultStale = result.status === 'success' && Boolean(result.inputSignature) && result.inputSignature !== currentSignature;
  const fixStale = fixResult.status === 'success' && Boolean(fixResult.inputSignature) && fixResult.inputSignature !== currentSignature;
  let fixedDocumentAvailable = false;
  if (fixResult.status === 'success' && !fixStale && fixResult.outputPath) {
    fixedDocumentAvailable = await fs.access(createWorkspacePaths(projectId).resolve(fixResult.outputPath)).then(() => true, () => false);
  }
  const review = state.review || { status: 'idle' };
  const issues = result.status === 'success' && review.status !== 'running'
    ? buildIssueList(result.groups || [], reviewForResult(result, review))
    : [];
  return {
    step: state.step,
    presetId: preset.id,
    presetTab: state.presetTab,
    resultTab: state.resultTab,
    useCredentialWords: state.useCredentialWords,
    aiReviewEnabled: state.aiReviewEnabled,
    fixAiEnabled: state.fixAiEnabled,
    file: state.file,
    result,
    review,
    issues,
    checkTask: taskForState(projectId, 'checkTask', state.checkTask),
    fixRules: state.fixRules,
    fixResult,
    fixTask: taskForState(projectId, 'fixTask', state.fixTask),
    reviewTask: taskForState(projectId, 'reviewTask', state.reviewTask),
    extractionTask: taskForState(projectId, 'extractionTask', state.extractionTask),
    currentSignature,
    resultStale,
    fixStale,
    fixedDocumentAvailable,
  };
}

export async function loadState(projectId: number): Promise<BlindCheckWebState> {
  return stateToWorkspace(projectId, await readState(projectId));
}

export async function saveUiState(
  projectId: number,
  patch: Record<string, unknown>,
): Promise<BlindCheckWebState> {
  const state = await readState(projectId);
  if (patch.step !== undefined) state.step = pick(patch.step, STEPS, state.step);
  if (patch.presetTab !== undefined) state.presetTab = pick(patch.presetTab, PRESET_TABS, state.presetTab);
  if (patch.resultTab !== undefined) state.resultTab = pick(patch.resultTab, RESULT_TABS, state.resultTab);
  if (patch.fixRules !== undefined) state.fixRules = normalizeFixRules(patch.fixRules);
  if (patch.fixAiEnabled !== undefined) state.fixAiEnabled = patch.fixAiEnabled === true;
  if (patch.useCredentialWords !== undefined) state.useCredentialWords = patch.useCredentialWords === true;
  await writeState(projectId, state);
  return loadState(projectId);
}

/** 持久化某类暗标任务的进度快照；由 taskProgress 调用。 */
export async function saveBlindCheckTask(projectId: number, field: BlindCheckTaskField, task: BlindCheckTaskState): Promise<void> {
  const state = await readState(projectId);
  state[field] = task;
  await writeState(projectId, state);
}

async function removeDirectoryContents(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  await fs.mkdir(dir, { recursive: true });
}

export async function importFile(projectId: number, fileName: string, buffer: Buffer): Promise<BlindCheckWebState> {
  const baseName = path.basename(String(fileName || '待检文档.docx'));
  const ext = path.extname(baseName).toLowerCase();
  if (ext !== '.docx') throw new Error('仅支持 .docx 文件，.doc / .wps 请先另存为 .docx 再检查');
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw new Error('文件不是有效的 Word 文档（.docx）');
  const contentHash = crypto.createHash('sha1').update(buffer).digest('hex');
  const id = `file-${contentHash.slice(0, 16)}`;
  const sourceRel = `${DIR_NAME}/source/${id}.docx`;
  const paths = createWorkspacePaths(projectId);
  await removeDirectoryContents(sourceDir(projectId));
  await removeDirectoryContents(fixedDir(projectId));
  await fs.writeFile(paths.resolve(sourceRel), buffer);
  const state = await readState(projectId);
  const timestamp = now();
  state.file = {
    id,
    fileName: baseName,
    size: buffer.length,
    modifiedAt: timestamp,
    importedAt: timestamp,
  };
  state.sourcePath = sourceRel;
  state.contentHash = contentHash;
  state.step = 'preset';
  state.result = null;
  state.review = null;
  state.fixResult = null;
  state.checkTask = null;
  state.reviewTask = null;
  state.fixTask = null;
  await writeState(projectId, state);
  return loadState(projectId);
}

export async function removeFile(projectId: number): Promise<BlindCheckWebState> {
  const state = await readState(projectId);
  await removeDirectoryContents(sourceDir(projectId));
  await removeDirectoryContents(fixedDir(projectId));
  state.file = null;
  state.sourcePath = null;
  state.contentHash = null;
  state.step = 'upload';
  state.result = null;
  state.review = null;
  state.fixResult = null;
  state.checkTask = null;
  state.reviewTask = null;
  state.fixTask = null;
  await writeState(projectId, state);
  return loadState(projectId);
}

export async function clearBlindCheck(projectId: number): Promise<BlindCheckWebState> {
  const state = await readState(projectId);
  await removeDirectoryContents(sourceDir(projectId));
  await removeDirectoryContents(fixedDir(projectId));
  state.step = 'upload';
  state.resultTab = 'all';
  state.file = null;
  state.sourcePath = null;
  state.contentHash = null;
  state.result = null;
  state.review = null;
  state.fixResult = null;
  state.checkTask = null;
  state.reviewTask = null;
  state.fixTask = null;
  state.extractionTask = null;
  await writeState(projectId, state);
  return loadState(projectId);
}

export async function selectPreset(projectId: number, presetId: string): Promise<BlindCheckWebState> {
  const state = await readState(projectId);
  const preset = await resolvePreset(projectId, presetId);
  state.presetId = preset.id;
  await writeState(projectId, state);
  return loadState(projectId);
}

function uniquePresetName(existing: BlindCheckPreset[], baseName: string): string {
  const names = new Set(existing.map((preset) => preset.name));
  const base = String(baseName || '').trim().slice(0, 30) || '招标文件格式要求';
  if (!names.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const suffix = `（${index}）`;
    const name = `${base.slice(0, 30 - suffix.length)}${suffix}`;
    if (!names.has(name)) return name;
  }
}

export async function createPreset(
  projectId: number,
  input: { name?: string; basePresetId?: string } = {},
): Promise<{ preset: BlindCheckPreset; state: BlindCheckWebState }> {
  const base = await resolvePreset(projectId, String(input.basePresetId || ''));
  const builtins = listBuiltinPresets();
  const custom = await readCustomPresets(projectId);
  const all = [...builtins, ...custom];
  const preset: BlindCheckPreset = {
    id: `preset-${crypto.randomUUID()}`,
    name: uniquePresetName(all, String(input.name || '').trim() || `${base.name.replace(/（参考）$/, '')} 副本`),
    description: `基于「${base.name}」创建`,
    builtin: false,
    profile: base.profile,
  };
  custom.push(preset);
  await writeCustomPresets(projectId, custom);
  const state = await readState(projectId);
  state.presetId = preset.id;
  await writeState(projectId, state);
  return { preset, state: await loadState(projectId) };
}

/** AI 提取生成预设：新建“我的预设”、保存来源与招标正文并选中；已有预设不覆盖。 */
export async function createExtractedPreset(
  projectId: number,
  input: {
    tenderName: string;
    tenderContent: string;
    profile: BlindCheckProfile;
    source: BlindCheckPresetSource;
  },
): Promise<{ preset: BlindCheckPreset; state: BlindCheckWebState }> {
  const builtins = listBuiltinPresets();
  const custom = await readCustomPresets(projectId);
  const all = [...builtins, ...custom];
  const tenderName = String(input.tenderName || '招标文件');
  const fieldCount = Object.keys(input.source?.fields || {}).length;
  const preset: BlindCheckPreset = {
    id: `preset-${crypto.randomUUID()}`,
    name: uniquePresetName(all, `${path.parse(tenderName).name}（AI 提取）`),
    description: `由 AI 从「${tenderName}」提取 ${fieldCount} 项格式要求，请逐项核对`,
    builtin: false,
    profile: normalizeProfile(input.profile),
    source: input.source,
  };
  custom.push(preset);
  await writeCustomPresets(projectId, custom);
  if (input.tenderContent) {
    await fs.mkdir(tenderDir(projectId), { recursive: true });
    await fs.writeFile(tenderPath(projectId, preset.id), String(input.tenderContent), 'utf8');
  }
  const state = await readState(projectId);
  state.presetId = preset.id;
  state.step = 'preset';
  await writeState(projectId, state);
  return { preset, state: await loadState(projectId) };
}

/** 预设对应的招标正文（AI 提取时保存），供复核逐条对照原文；旧预设或手工预设返回 null。 */
export async function readPresetTender(projectId: number, presetId: string): Promise<{ fileName: string; content: string } | null> {
  try {
    const content = await fs.readFile(tenderPath(projectId, presetId), 'utf8');
    if (!content.trim()) return null;
    const preset = await resolvePreset(projectId, presetId);
    return { fileName: preset.source?.tenderName || '招标文件', content };
  } catch {
    return null;
  }
}

/** 技术方案中已保存的招标文件正文；没有时返回空内容。 */
export async function readTechnicalPlanTender(projectId: number): Promise<{ fileName: string; content: string; available: boolean }> {
  try {
    const content = await fs.readFile(createWorkspacePaths(projectId).resolve('technical-plan/tender.md'), 'utf8');
    return { fileName: '技术方案招标文件', content, available: Boolean(content.trim()) };
  } catch {
    return { fileName: '技术方案招标文件', content: '', available: false };
  }
}

export async function updatePreset(
  projectId: number,
  presetId: string,
  patch: { name?: string; description?: string; profile?: unknown },
): Promise<BlindCheckWebState> {
  if (findBuiltinPreset(presetId)) throw new Error('内置预设不能修改，请先复制为我的预设');
  const custom = await readCustomPresets(projectId);
  const index = custom.findIndex((preset) => preset.id === presetId);
  if (index < 0) throw new Error('预设不存在，请刷新后重试');
  const current = custom[index];
  custom[index] = {
    ...current,
    name: patch.name !== undefined ? String(patch.name || '').trim().slice(0, 30) || current.name : current.name,
    description: patch.description !== undefined ? String(patch.description || '').slice(0, 200) : current.description,
    profile: patch.profile !== undefined ? normalizeProfile(patch.profile) : current.profile,
  };
  await writeCustomPresets(projectId, custom);
  return loadState(projectId);
}

export async function deletePreset(projectId: number, presetId: string): Promise<BlindCheckWebState> {
  if (findBuiltinPreset(presetId)) throw new Error('内置预设不能删除');
  const custom = await readCustomPresets(projectId);
  const next = custom.filter((preset) => preset.id !== presetId);
  if (next.length === custom.length) throw new Error('预设不存在，请刷新后重试');
  await writeCustomPresets(projectId, next);
  await fs.rm(tenderPath(projectId, presetId), { force: true }).catch(() => undefined);
  const state = await readState(projectId);
  if (state.presetId === presetId) state.presetId = DEFAULT_PRESET_ID;
  await writeState(projectId, state);
  return loadState(projectId);
}

export async function saveResult(projectId: number, result: BlindCheckResultState): Promise<BlindCheckWebState> {
  const state = await readState(projectId);
  state.result = result;
  await writeState(projectId, state);
  return loadState(projectId);
}

export async function saveReview(projectId: number, review: BlindCheckReviewState): Promise<void> {
  const state = await readState(projectId);
  state.review = review;
  await writeState(projectId, state);
}

export async function saveFixResult(projectId: number, fixResult: BlindCheckFixResultState): Promise<BlindCheckWebState> {
  const state = await readState(projectId);
  state.fixResult = fixResult;
  await writeState(projectId, state);
  return loadState(projectId);
}

export async function setFixRules(projectId: number, fixRules: unknown): Promise<BlindCheckWebState> {
  return saveUiState(projectId, { fixRules });
}

export function fixedOutputRelativePath(fileId: string): string {
  const safeId = String(fileId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${DIR_NAME}/fixed/${safeId}.docx`;
}

export function fixedDirPath(projectId: number): string {
  return fixedDir(projectId);
}

export function resolveWorkspacePath(projectId: number, relativePath: string): string {
  return createWorkspacePaths(projectId).resolve(relativePath);
}

export function pickResultTab(value: unknown): (typeof RESULT_TABS)[number] {
  return pick(value, RESULT_TABS, 'all');
}

export function isCategory(value: unknown): value is BlindCheckCategory {
  return typeof value === 'string' && RESULT_TABS.includes(value as (typeof RESULT_TABS)[number]);
}
