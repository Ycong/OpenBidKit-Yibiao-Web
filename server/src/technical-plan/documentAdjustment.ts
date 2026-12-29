// 正文阶段「AI 调整」上下文 / 文件 / 校验与同步（移植自桌面 bidDocumentAdjustmentContext.cjs
// 与 bidDocumentAdjustmentSync.cjs 的纯逻辑部分）。
//
// Web 与桌面的存储差异：
//  - 桌面把目录/正文/全局事实放在本地 SQLite + 正文/<id>.html，Agent 可直接改正式文件并写数据库；
//  - Web 正式数据在 PostgreSQL（多项目隔离），Agent 运行在独立 worktree，不能直接写库。
//    因此这里把「当前目录 + 每节正文」写成 Agent 工作区的可编辑文件（项目目录.json、正文/<id>.md），
//    Agent 只改工作区文件；任务结束后由程序校验并回写正式 Store（目录结构/状态/字数/修订号），
//    与桌面「Agent 改权威数据 → synchronizeAdjustment 刷新派生状态」的流程等价。
//  - 正文在 Web 是 Markdown（导出时转受限 HTML），所以正文文件是 .md 而不是 .html；
//    图片仍是 Markdown 内引用，目录/正文均为权威数据。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AgentTaskFile } from '../agent/types';
import { normalizeOutlineContentModeValue } from './outlineModes';
import type {
  ContentGenerationSectionState,
  OutlineData,
  OutlineItem,
  TechnicalPlanState,
} from './store';
import { countContentWords } from '../tasks/utils/contentGenerationHelpers';

export const BID_DOCUMENT_ADJUSTMENT_TASK_KEY = 'technical-plan-document-adjustment';
export const ADJUSTMENT_OUTLINE_FILE = '项目目录.json';
export const ADJUSTMENT_MATERIALS_FILE = '材料与存储.md';
export const ADJUSTMENT_PROJECT_FILE = '参考/项目资料.md';
export const ADJUSTMENT_REQUIREMENT_FILE = '调整要求.md';
export const ADJUSTMENT_RESULT_FILE = '调整说明.md';
export const ADJUSTMENT_CONTENT_PREFIX = '正文/';

export interface AdjustmentLeaf {
  id: string;
  number: string;
  title: string;
  description: string;
  contentMode: string;
  content: string;
  status: string;
  error?: string;
  file: string;
}

export interface DocumentAdjustmentContext {
  plan: TechnicalPlanState;
  leaves: AdjustmentLeaf[];
  projectName: string;
}

export function adjustmentContentFile(id: string): string {
  return `${ADJUSTMENT_CONTENT_PREFIX}${encodeURIComponent(String(id || ''))}.md`;
}

function collectLeafItems(items: OutlineItem[] | undefined, out: OutlineItem[] = []): OutlineItem[] {
  for (const item of items || []) {
    if (item.children?.length) collectLeafItems(item.children, out);
    else out.push(item);
  }
  return out;
}

/** 收集当前目录叶子（含正文状态），编号沿用 Web 的层级 ID。 */
export function collectAdjustmentLeaves(plan: Partial<TechnicalPlanState> | Record<string, unknown>): AdjustmentLeaf[] {
  const outline = ((plan as { outlineData?: OutlineData | null })?.outlineData?.outline || []) as OutlineItem[];
  const sections = ((plan as { contentGenerationSections?: Record<string, ContentGenerationSectionState> })?.contentGenerationSections || {});
  return collectLeafItems(outline).map((item) => {
    const id = String(item.id || '');
    const content = String(sections[id]?.content ?? item.content ?? '');
    return {
      id,
      number: id,
      title: String(item.title || '').trim() || '未命名章节',
      description: String(item.description || '').trim(),
      contentMode: String(item.contentMode || 'ai-generate'),
      content,
      status: String(sections[id]?.status || (content.trim() ? 'success' : 'idle')),
      ...(sections[id]?.error ? { error: sections[id]!.error } : {}),
      file: adjustmentContentFile(id),
    };
  });
}

export function buildAdjustmentContext(plan: TechnicalPlanState): DocumentAdjustmentContext {
  return {
    plan,
    leaves: collectAdjustmentLeaves(plan),
    projectName: String((plan as { outlineData?: OutlineData | null })?.outlineData?.project_name || '').trim(),
  };
}

// ---- Agent 工作区文件 ----

interface EditableOutlineNode {
  id: string;
  title: string;
  description?: string;
  content_mode?: string;
  children?: EditableOutlineNode[];
}

function compactOutlineForAgent(items: OutlineItem[] | undefined): EditableOutlineNode[] {
  return (items || []).map((item) => ({
    id: String(item.id || ''),
    title: String(item.title || ''),
    ...(item.description ? { description: String(item.description) } : {}),
    content_mode: String(item.contentMode || 'ai-generate'),
    ...(item.children?.length ? { children: compactOutlineForAgent(item.children) } : {}),
  }));
}

export function buildAdjustmentOutlineJson(plan: TechnicalPlanState): string {
  const outlineData = (plan as { outlineData?: OutlineData | null }).outlineData;
  return JSON.stringify({
    project_name: outlineData?.project_name || '',
    ...(outlineData?.project_overview ? { project_overview: outlineData.project_overview } : {}),
    outline: compactOutlineForAgent(outlineData?.outline),
  }, null, 2);
}

function truncate(text: unknown, limit: number): string {
  const value = String(text || '').trim();
  return value.length > limit ? `${value.slice(0, limit)}\n…（已截断）` : value;
}

/** 只读项目资料：项目概述、技术需求、招标分析摘要、全局事实、招标正文节选。 */
export function buildAdjustmentProjectReference(plan: TechnicalPlanState, tenderMarkdown = ''): string {
  const lines: string[] = ['# 项目资料（只读）', ''];
  const outlineData = (plan as { outlineData?: OutlineData | null }).outlineData;
  lines.push('## 项目概述', String(outlineData?.project_overview || plan.projectOverview || '（无）').trim(), '');
  lines.push('## 技术需求', truncate(plan.techRequirements, 6000) || '（无）', '');
  const analysisLines: string[] = [];
  for (const task of Object.values(plan.bidAnalysisTasks || {})) {
    const content = String(task?.content || '').trim();
    if (!content || (task?.status && task.status !== 'success')) continue;
    analysisLines.push(`### ${task?.label || '招标分析'}\n${truncate(content, 8000)}`);
  }
  lines.push('## 招标分析', analysisLines.length ? analysisLines.join('\n\n') : '（无）', '');
  const facts = (plan.globalFacts || [])
    .map((group) => `### ${String(group?.title || '全局事实').trim()}\n${String(group?.content || '').trim()}`)
    .filter((block) => block.trim().length > 4);
  lines.push('## 全局事实变量（以正式数据为准，如与本文件冲突以正文要求为准）', facts.length ? facts.join('\n\n') : '（无）', '');
  if (String(tenderMarkdown || '').trim()) {
    lines.push('## 招标正文节选', truncate(tenderMarkdown, 12000), '');
  }
  return lines.join('\n');
}

export function buildAdjustmentMaterials(context: DocumentAdjustmentContext): string {
  return `# 材料与存储

## 工作区文件（你只能修改这些）
- ${ADJUSTMENT_OUTLINE_FILE}：投标文件目录树（当前正式目录）。可改标题/描述/处理方式/层级/顺序，可增删节点；节点 id 必须保持唯一，已有节点的 id 不要改动；新增节点请自行分配唯一 id（建议沿用层级编号，如 3.5、3.5.1 或随机 UUID）并保持 id 稳定，新增叶子默认处理方式 ai-generate。
- ${ADJUSTMENT_CONTENT_PREFIX}<节点ID>.md：每个叶子小节的正文（Markdown，文件名是节点 ID 的 URL 编码）。可以修改已有小节正文，也可以为新增小节新建对应文件；文件名必须与目录中的节点 ID 对应（新增节点若程序分配 id，请用你写进目录的 id）。
- ${ADJUSTMENT_REQUIREMENT_FILE}：本次调整要求（只读）。
- ${ADJUSTMENT_PROJECT_FILE}：项目资料（只读）。
- ${ADJUSTMENT_RESULT_FILE}：结束时写 1-2 句话说明实际修改和未完成事项（可选，输出文件）。

## 规则
1. 只改本次任务涉及的内容，保留其余小节的实质信息、事实参数、承诺与图片引用；不要无理由重写全文。
2. 目录中的节点 ID 是正文文件名与导出锚点的依据，新增节点自行分配全局唯一 id（建议沿用层级编号，如 3.5、3.5.1，或随机 UUID），不要与已有 id 冲突。
3. 删除目录节点时，对应正文文件可保留（程序按目录决定是否保留正文）或被忽略；不要删除其他无关节点的正文文件。
4. 正文使用 Markdown；编号、标题由程序按目录渲染，不要在正文里重复当前小节标题。原方案/招标文件等参考资料不要照抄，不要编造资质、业绩、人员、报价或参数；缺少依据时写【待填写：原因】。
5. 修改完成后在 ${ADJUSTMENT_RESULT_FILE} 写简要说明；程序会按目录与正文文件同步正式数据并刷新状态。
6. 不要修改无关文件，不要输出与任务无关的长篇说明。`;
}

export function buildAdjustmentFiles(
  context: DocumentAdjustmentContext,
  extras: { tenderMarkdown?: string } = {},
): AgentTaskFile[] {
  const files: AgentTaskFile[] = [
    { path: ADJUSTMENT_OUTLINE_FILE, content: buildAdjustmentOutlineJson(context.plan) },
    { path: ADJUSTMENT_MATERIALS_FILE, content: buildAdjustmentMaterials(context) },
    { path: ADJUSTMENT_PROJECT_FILE, content: buildAdjustmentProjectReference(context.plan, extras.tenderMarkdown || '') },
  ];
  for (const leaf of context.leaves) {
    files.push({ path: leaf.file, content: leaf.content || '' });
  }
  return files;
}

// ---- 提示词 ----

const ADJUSTMENT_TASK_KINDS: Record<'adjust' | 'export', { title: string; heading: string; completion: string }> = {
  adjust: {
    title: '投标文件修改',
    heading: '修改要求',
    completion: `修改工作区中的目录和正文文件后结束本轮。程序会按你的修改同步正式数据并刷新小节状态，发现问题会把具体报错发回；如需继续请在新的要求中说明。`,
  },
  export: {
    title: '导出修复',
    heading: '导出失败信息',
    completion: '以整本导出通过为目标，只修改造成这次失败的数据，改完结束本轮。程序会按原导出配置重新整本导出，成功即完成；失败会把新的报错发回。',
  },
};

export function buildAdjustmentPrompt(
  context: DocumentAdjustmentContext,
  options: { kind: 'adjust' | 'export'; requirement: string },
): string {
  const task = ADJUSTMENT_TASK_KINDS[options.kind];
  return `【新任务：${task.title}】
本会话之前的任务都已结束（无论成败），不再继续处理；只完成本条消息中的任务。

${task.heading}：
${options.requirement}

完成方式：${task.completion}

输入文件（当前工作区，每次发送任务时由程序按最新数据重写，只读说明见 ${ADJUSTMENT_MATERIALS_FILE}）：
- ${ADJUSTMENT_OUTLINE_FILE}：当前目录树（节点 ID、标题、描述、处理方式、层级）——可编辑。
- ${ADJUSTMENT_CONTENT_PREFIX}<节点ID>.md：各叶子小节正文——可编辑。
- ${ADJUSTMENT_PROJECT_FILE}：项目概述、技术需求、招标分析摘要、全局事实与招标正文节选——只读。
- ${ADJUSTMENT_REQUIREMENT_FILE}：本次要求。

分工：你只负责把本次任务落实到目录和正文文件上；状态刷新、字数统计、导出等程序自动处理不需要你做。
做法：确定涉及的节点和数据，读取要改的当前内容，修改后结束本轮。只读取与本次任务直接相关的内容；不编写校验、转换或导出脚本。项目：${context.projectName || '未命名项目'}（当前 ${context.leaves.length} 个叶子小节）。
结束时用一两句话说明实际修改和未完成事项（写入 ${ADJUSTMENT_RESULT_FILE} 或在最终回复中说明）。`;
}

export const DEFAULT_SECTION_REQUIREMENT = '尚无正文的小节按目录、全局事实设定和项目资料编写正文；有上次记录问题的小节修正这些问题；其余小节保留实质信息、事实参数、承诺及现有图片，整理段落顺序、合并重复表述，并修正含糊或不连贯的表达。';

/** 页面指定小节时由程序写明位置和现状（要求为空时按各节现状处理）。 */
export function buildSectionRequirement(
  context: DocumentAdjustmentContext,
  sectionIds: string[],
  requirement: string,
): string {
  const ids = new Set((sectionIds || []).map((id) => String(id || '')));
  const items = context.leaves.filter((section) => ids.has(section.id)).map((section) => {
    const written = Boolean(section.content.trim());
    const error = section.status === 'error' ? section.error : '';
    return `- ${[section.number, section.title].filter(Boolean).join(' ')}（稳定 ID：${section.id}，文件：${section.file}，${written ? '已有正文' : '尚无正文'}${error ? `，上次记录的问题：${error}` : ''}）`;
  });
  if (!items.length) {
    throw new Error('指定的调整小节不存在或不是叶子小节');
  }
  return `${String(requirement || '').trim() || DEFAULT_SECTION_REQUIREMENT}

涉及小节：
${items.join('\n')}
只修改上述小节，未要求调整的内容和图片保持不变。`;
}

// ---- 读取并校验 Agent 工作区（可在 validateOutput 内抛错触发同会话修复） ----

export interface ParsedAdjustment {
  outlineData: OutlineData;
  contents: Record<string, string>;
  errors: string[];
  changedOutline: boolean;
  changedContentIds: string[];
  removedNodeIds: string[];
}

function flattenEditableOutline(items: Array<Record<string, unknown>>, parentId: string | null, out: Array<{ item: Record<string, unknown>; parent: string | null }>): void {
  for (const item of items) {
    out.push({ item, parent: parentId });
    const children = Array.isArray(item.children) ? item.children as Array<Record<string, unknown>> : [];
    if (children.length) flattenEditableOutline(children, String(item.id || ''), out);
  }
}

function outlineStructureKey(items: Array<{ item: Record<string, unknown>; parent: string | null }>): string {
  return items.map(({ item, parent }) => [
    String(item.id || ''), parent || '', String(item.title || ''),
    String(item.description || ''), String(item.contentMode || item.content_mode || ''),
  ].join('\u0000')).sort().join('\u0001');
}

function nextAvailableId(parentId: string | null, used: Set<string>): string {
  if (parentId) {
    let index = 1;
    while (used.has(`${parentId}.${index}`)) index += 1;
    return `${parentId}.${index}`;
  }
  let index = 1;
  while (used.has(String(index))) index += 1;
  return String(index);
}

function readFileIfExists(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * 读取 Agent 工作区修改结果并按当前正式目录做规范化/校验。
 * - 目录 JSON 结构非法、缺失标题、重复已有 id、节点新增但正文文件与节点不匹配等问题抛错（由 Agent 修复）；
 * - 新增节点缺 id 时自动分配层级 id，同时用「新 id」寻找对应正文文件（Agent 可自拟 id）。
 */
export function readAdjustmentWorkspace(
  workspaceDir: string,
  context: DocumentAdjustmentContext,
): ParsedAdjustment {
  const previousOutline = (context.plan.outlineData?.outline || []) as OutlineItem[];
  const previousItems = new Map<string, OutlineItem>();
  const collect = (items: OutlineItem[]) => {
    for (const item of items) {
      if (item.id) previousItems.set(String(item.id), item);
      if (item.children?.length) collect(item.children);
    }
  };
  collect(previousOutline);
  const previousLeaves = collectAdjustmentLeaves(context.plan);
  const previousById = new Map(previousLeaves.map((leaf) => [leaf.id, leaf]));
  const previousFlat: Array<{ item: Record<string, unknown>; parent: string | null }> = [];
  const previousJson = previousOutline as unknown as Array<Record<string, unknown>>;
  flattenEditableOutline(previousJson, null, previousFlat);
  const beforeStructure = outlineStructureKey(previousFlat);

  const outlineFile = path.join(workspaceDir, ADJUSTMENT_OUTLINE_FILE);
  const rawOutline = readFileIfExists(outlineFile);
  if (rawOutline === null) {
    throw new Error(`工作区缺少 ${ADJUSTMENT_OUTLINE_FILE}，请保留目录文件并只做必要修改`);
  }
  let parsedOutline: unknown;
  try {
    parsedOutline = JSON.parse(rawOutline);
  } catch (error) {
    throw new Error(`${ADJUSTMENT_OUTLINE_FILE} 不是合法 JSON：${(error as Error).message}`);
  }
  const source = parsedOutline as { outline?: unknown };
  if (!source || !Array.isArray(source.outline)) {
    throw new Error(`${ADJUSTMENT_OUTLINE_FILE} 必须包含 outline 数组`);
  }

  const usedIds = new Set<string>();
  const newLeaves: Array<{ id: string; title: string; description: string; contentMode: string; rawId: string | null }> = [];
  const normalizeNode = (node: Record<string, unknown>, parentId: string | null): OutlineItem => {
    const title = String(node.title || '').trim();
    if (!title) throw new Error('目录节点缺少 title');
    let id = String(node.id || '').trim();
    const isExisting = Boolean(id && previousItems.has(id));
    if (id && usedIds.has(id)) {
      if (isExisting) throw new Error(`目录节点 ID 重复：${id}`);
      id = '';
    }
    if (!id) id = nextAvailableId(parentId, usedIds);
    if (usedIds.has(id)) throw new Error(`目录节点 ID 重复：${id}`);
    usedIds.add(id);
    const previous = previousItems.get(id);
    const contentMode = normalizeOutlineContentModeValue(
      node.content_mode ?? node.contentMode ?? previous?.contentMode ?? 'ai-generate',
    );
    const children = Array.isArray(node.children) ? (node.children as Array<Record<string, unknown>>) : [];
    const normalized: OutlineItem = {
      ...(previous || {}),
      id,
      title,
      description: String(node.description ?? previous?.description ?? '').trim(),
      contentMode,
    };
    delete normalized.children;
    if (children.length) {
      normalized.children = children.map((child) => normalizeNode(child, id));
    }
    return normalized;
  };
  const outline = (source.outline as Array<Record<string, unknown>>).map((node) => normalizeNode(node, null));

  // 记录新叶子（用于正文文件查找）；已有叶子沿用 id 稳定对应文件。
  const normalizedFlat: Array<{ item: Record<string, unknown>; parent: string | null }> = [];
  flattenEditableOutline(outline as unknown as Array<Record<string, unknown>>, null, normalizedFlat);
  const normalizedIds = new Set(normalizedFlat.map(({ item }) => String(item.id || '')));
  for (const { item } of normalizedFlat) {
    const id = String(item.id || '');
    if (!previousById.has(id) && !Array.isArray(item.children)) {
      newLeaves.push({
        id,
        title: String(item.title || ''),
        description: String(item.description || ''),
        contentMode: String(item.contentMode || 'ai-generate'),
        rawId: null,
      });
    }
  }
  // 规范目录里正文文件路径：已有叶子读它们自己的文件；新增叶子若 Agent 写下自拟 id，
  // 其文件路径也被预置为 正文/<raw id>.md，但规范化后 id 可能不同——因此文件匹配以「最终 id」优先，
  // 其次按之前 Agent 自拟 id（无法获取时用空内容，由 Agent 修正）。
  const contents: Record<string, string> = {};
  const contentDir = path.join(workspaceDir, '正文');
  const errors: string[] = [];
  const changedContentIds: string[] = [];
  for (const { item } of normalizedFlat) {
    const id = String(item.id || '');
    if (Array.isArray(item.children)) continue;
    const file = path.join(workspaceDir, adjustmentContentFile(id));
    let content = readFileIfExists(file);
    if (content === null) {
      const previous = previousById.get(id);
      if (previous && previous.content.trim()) {
        errors.push(`小节 ${id}《${String(item.title || '')}》的正文文件 ${adjustmentContentFile(id)} 缺失；如要保留该小节请恢复文件，如要删除请同时从目录移除节点`);
        content = previous.content;
      } else {
        content = '';
      }
    }
    content = String(content || '');
    contents[id] = content;
    const previousContent = previousById.get(id)?.content ?? '';
    if (content !== previousContent) changedContentIds.push(id);
  }
  // 新增节点若 Agent 把正文写到了别的文件名（例如它自拟 id 但程序分配了新 id），检查新叶子附近文件：
  // 把没有对应已有节点的 正文/*.md 作为「新增/未引用正文」提示，不自动猜测归属以免错配。
  const referenced = new Set(Object.keys(contents).map((id) => path.basename(adjustmentContentFile(id))));
  // 被删除节点/被移除叶子的旧正文文件允许保留（材料说明允许不删除），不视为孤立文件。
  const previousLeafFiles = new Set(previousLeaves.map((leaf) => path.basename(adjustmentContentFile(leaf.id))));
  try {
    for (const name of fs.readdirSync(contentDir)) {
      if (name.endsWith('.md') && !referenced.has(name) && !previousLeafFiles.has(name)) {
        errors.push(`正文目录存在未被目录引用的正文文件 正文/${name}（可能是新增节点的 ID 与目录不一致）；请让新增节点 id 与正文文件名一致`);
      }
    }
  } catch {
    // 没有正文目录时视为全部为空。
  }

  const removedNodeIds = Array.from(previousItems.keys()).filter((id) => !normalizedIds.has(id));
  const afterStructure = outlineStructureKey(normalizedFlat);
  const outlineData: OutlineData = {
    ...(context.plan.outlineData || {}),
    outline,
  };
  return {
    outlineData,
    contents,
    errors,
    changedOutline: beforeStructure !== afterStructure,
    changedContentIds,
    removedNodeIds,
  };
}

// ---- 同步到正式状态（纯逻辑；runner 负责写 Store） ----

export interface AdjustmentSyncResult {
  outlineData: OutlineData;
  contentGenerationSections: Record<string, ContentGenerationSectionState>;
  contentGenerationRuntime: Record<string, unknown>;
  contentGenerationTask?: Record<string, unknown>;
  changedNodeIds: string[];
  rulePageRecompile: boolean;
}

function flattenAll(items: OutlineItem[], out: OutlineItem[] = []): OutlineItem[] {
  for (const item of items) {
    out.push(item);
    if (item.children?.length) flattenAll(item.children, out);
  }
  return out;
}

export function syncAdjustmentToPlan(
  plan: TechnicalPlanState,
  parsed: ParsedAdjustment,
): AdjustmentSyncResult {
  const outline = parsed.outlineData.outline || [];
  const leaves: OutlineItem[] = [];
  const collectLeaves = (items: OutlineItem[]) => {
    for (const item of items) {
      if (item.children?.length) collectLeaves(item.children);
      else leaves.push(item);
    }
  };
  collectLeaves(outline);
  const previousSections = plan.contentGenerationSections || {};
  const previousLeaves = collectAdjustmentLeaves(plan);
  const previousById = new Map(previousLeaves.map((leaf) => [leaf.id, leaf]));
  const nowIso = new Date().toISOString();
  const runtime: Record<string, any> = {
    ...((plan.contentGenerationRuntime as Record<string, unknown>) || {}),
    section_words: { ...(((plan.contentGenerationRuntime as Record<string, unknown>)?.section_words as Record<string, number>) || {}) },
    content_revision: crypto.randomUUID(),
    updated_at: nowIso,
  };
  const sectionWords: Record<string, number> = {};
  const states: Record<string, ContentGenerationSectionState> = {};
  const changedNodeIds = new Set<string>();
  for (const leaf of leaves) {
    const id = String(leaf.id || '');
    const content = parsed.contents[id] ?? '';
    const hadContent = Boolean(previousById.get(id)?.content.trim());
    const contentChanged = content !== (previousById.get(id)?.content ?? '');
    if (contentChanged) changedNodeIds.add(id);
    const previousSection = previousSections[id];
    let status = content.trim() ? 'success' : 'idle';
    let error: string | undefined;
    if (!content.trim() && hadContent) {
      status = 'error';
      error = '正文已删除但目录仍引用该小节';
    }
    if (previousSection?.status === 'error' && !contentChanged && error === undefined) {
      // 未改动的失败小节保留原错误，避免调整其他小节时丢失失败记录。
      status = 'error';
      error = previousSection.error || error;
    }
    if (content.trim()) {
      sectionWords[id] = countContentWords(content);
      if (previousSection?.error && !contentChanged) {
        // 有正文但原来记录失败，保持原状态避免悄悄失败转成功。
        status = previousSection.status === 'error' ? 'error' : 'success';
        error = previousSection.error;
      }
    }
    states[id] = {
      id,
      title: String(leaf.title || ''),
      status,
      content,
      ...(error ? { error } : {}),
      updated_at: nowIso,
    };
    if (previousSection?.title !== String(leaf.title || '')) changedNodeIds.add(id);
  }
  runtime.section_words = sectionWords;
  const currentIds = new Set(leaves.map((leaf) => String(leaf.id || '')));
  for (const id of Object.keys(previousSections)) {
    if (!currentIds.has(id)) changedNodeIds.add(id);
  }
  for (const id of parsed.removedNodeIds) changedNodeIds.add(id);
  if (parsed.changedOutline) {
    // 目录结构变化：标题/描述/层级等使旧派生状态失效（规则页码/配图计划等）。
    runtime.rule_page = undefined;
    runtime.phase = 'adjusting';
    runtime.content_revision = runtime.content_revision;
  }
  // 把正文回写进 outline 节点，保证 updateTechnicalPlan({outlineData}) 持久化节点 content。
  const contentById = parsed.contents;
  const outlineWithContent: OutlineItem[] = (() => {
    const walk = (items: OutlineItem[]): OutlineItem[] => items.map((item) => {
      const id = String(item.id || '');
      if (item.children?.length) return { ...item, children: walk(item.children) };
      return { ...item, content: contentById[id] ?? '' };
    });
    return walk(outline);
  })();
  let contentGenerationTask: Record<string, unknown> | undefined;
  const previousTask = plan.contentGenerationTask as Record<string, unknown> | undefined;
  if (previousTask && previousTask.stats && typeof previousTask.stats === 'object') {
    const stats = previousTask.stats as Record<string, unknown>;
    const contentStats = (stats.content as Record<string, unknown>) || {};
    contentGenerationTask = {
      ...previousTask,
      stats: {
        ...stats,
        content: {
          ...contentStats,
          current_words: Object.entries(states).reduce((sum, [, section]) => sum + countContentWords((section as ContentGenerationSectionState).content || ''), 0),
          preview_ready_section_ids: Object.values(states).filter((section) => section.status === 'success').map((section) => section.id),
        },
      },
    };
  }
  return {
    outlineData: { ...parsed.outlineData, outline: outlineWithContent },
    contentGenerationSections: states,
    contentGenerationRuntime: runtime,
    ...(contentGenerationTask ? { contentGenerationTask } : {}),
    changedNodeIds: Array.from(changedNodeIds),
    rulePageRecompile: parsed.changedOutline,
  };
}
