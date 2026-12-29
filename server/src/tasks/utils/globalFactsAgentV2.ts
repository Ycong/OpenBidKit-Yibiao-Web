// 全局事实设定 Agent V2 路径（对齐桌面 globalFactsTaskV2.cjs 的核心协议，保留旧 AI 流程作为 fallback）。
// 复用 Agent V2 通用状态机：规划 → 执行 → 校验 → 修复/诊断（有限轮）→ 完成/降级。

import type { PrismaClient } from '@prisma/client';
import type { AgentService } from '../../agent/types';
import { isAgentBusyResult } from '../../agent/types';
import {
  loadPersistentAgentTask,
  type PersistentAgentTaskState,
} from '../../agent/pi/piPersistentTaskStore';
import { getAgentV2Progress, summarizeAgentV2State } from '../../agent/v2/stateMachine';
import { runAgentV2Task } from '../../agent/v2/task';
import type { AgentV2State, AgentV2StateStore } from '../../agent/v2/types';
import {
  buildCredentialFacts,
  selectCredentialFactSections,
} from '../../credential-library/facts';
import { loadCredentialSnapshot } from '../../credential-library/store';
import { buildBidSectionContextHint } from './bidAnalysis';
import {
  formatBidAnalysisFactsForPrompt,
  formatOutlineForPrompt,
  loadKnowledgeItems,
  normalizeReferenceDocumentIds,
  normalizeGlobalFactsResponse,
  sourceRequiresDurationFact,
  validateGlobalFactsMinimumQuality,
  validateGlobalFactsResponse,
  type GlobalFactGroup,
  type KnowledgeItem,
} from './globalFactsHelpers';

export const GLOBAL_FACTS_AGENT_TASK_KEY = 'technical-plan-global-facts';
export const GLOBAL_FACTS_AGENT_OUTPUT_FILE = 'global-facts.json';
export const GLOBAL_FACTS_AGENT_TIMEOUT_MS = 15 * 60 * 1000;
const CREDENTIAL_FACTS_FILE = '资信库.json';

export const GLOBAL_FACTS_AGENT_JSON_SCHEMA = {
  type: 'object',
  required: ['groups'],
  additionalProperties: false,
  properties: {
    groups: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['id', 'title', 'content'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1 },
          title: { type: 'string', minLength: 1 },
          content: { type: 'string', minLength: 1 },
        },
      },
    },
  },
};

interface GlobalFactsV2WorkspaceStore {
  loadTechnicalPlan(): Promise<Record<string, unknown>>;
  readTenderMarkdown(): Promise<string>;
  readOriginalPlanMarkdown?: () => Promise<string>;
  readTenderSourceMarkdown?: (sourceId: string) => Promise<string>;
}

export interface GlobalFactsAgentV2Deps {
  projectId: number;
  taskId: string;
  agentService: AgentService;
  prisma: PrismaClient;
  workspaceStore: GlobalFactsV2WorkspaceStore;
  knowledgeBaseService: { readItems?: (documentId: string) => Promise<Array<Record<string, unknown>>> } | null;
  payload: Record<string, unknown>;
  signal?: AbortSignal;
  log: (message: string, progress?: number) => Promise<void>;
  onState?: (state: AgentV2State) => void | Promise<void>;
  /** 旧 AI 流程 fallback；返回旧流程生成的 groups。 */
  fallback: () => Promise<GlobalFactGroup[]>;
  store?: AgentV2StateStore | null;
  resume?: boolean;
  maxRepairRounds?: number;
  maxDiagnosticRounds?: number;
}

export interface GlobalFactsAgentV2Result {
  groups: GlobalFactGroup[];
  state: AgentV2State;
  degraded: boolean;
}

function singleLine(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function sanitizeFileName(value: unknown, fallback: string): string {
  const cleaned = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
    .replace(/\.md$/i, '');
  const stem = cleaned || fallback;
  return Array.from(stem).slice(0, 80).join('');
}

function padIndex(index: number): string {
  return String(index + 1).padStart(2, '0');
}

function parseJsonObject(raw: unknown): unknown {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('输出为空');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(candidate);
  } catch (error) {
    throw new Error(`输出不是合法 JSON：${(error as Error)?.message || String(error)}`);
  }
}

function normalizeGlobalFactsMode(value: unknown): 'fabricate' | 'placeholder' | 'omit' {
  return value === 'omit' || value === 'placeholder' ? value : 'fabricate';
}

function buildMissingValueRule(mode: 'fabricate' | 'placeholder' | 'omit'): string {
  if (mode === 'omit') {
    return '用户资料已经给出明确事实时，使用资料中的事实值。用户资料没有给出具体值时，该项仍须保留，写成不涉及具体时间、地点、人员、业绩、证书、规格型号、工艺步骤、数量指标的正确笼统承诺，表明本投标文件按招标要求执行该项，但不展开具体做法。严禁省略该项，严禁杜撰具体值或编造投标报价金额。';
  }
  if (mode === 'placeholder') {
    return '用户资料已经给出明确事实时，使用资料中的事实值。用户资料没有给出具体值时，该项仍须保留，值必须逐字写成【待填写】，不要改写成“待定”“TBD”或其他说法，也不要编造具体值或投标报价金额。严禁省略该项。';
  }
  return '用户资料已经给出明确事实时，使用资料中的事实值。用户资料没有给出具体值，但该信息对整本投标文件一致性重要时，根据项目语境补足一套合理、稳定、不冲突的具体事实值（不在此阶段编造具体投标报价金额）。';
}

function formatKnowledgeItemFile(item: KnowledgeItem): string {
  const title = String(item?.title || '知识库条目').trim();
  const resume = String(item?.resume || '').trim() || '无';
  const content = String(item?.content || '').trim();
  return `# ${title}\n\n简介：${resume}\n\n${content}`.trim();
}

function buildFileCatalog(input: {
  tenderPaths: string[];
  isWorkingCopy: boolean;
  hasSectionHint: boolean;
  knowledgeCount: number;
  hasOriginalPlan: boolean;
  credentialSections: string[];
}): string {
  const lines: string[] = [];
  if (input.tenderPaths.length) {
    const listed = input.tenderPaths.join('、');
    if (input.isWorkingCopy) {
      lines.push(`- ${listed}：排除其他标段后的当前投标范围正文，用于确定大项并提取明确事实；不要扩展到其他标段。`);
    } else {
      const multiNote = input.tenderPaths.length > 1 ? '；多份都要看' : '';
      lines.push(`- ${listed}：招标原文，用于确定大项并提取明确事实${multiNote}。`);
    }
  }
  lines.push('- 项目概述.md：项目背景、工程/采购范围与关键约束，用于确定大项。');
  lines.push('- 招标解析结果.md：招标文件解析阶段已抽出的项目信息、甲方信息、交货和服务要求、响应文件要求，用于确定大项并提取明确值。');
  lines.push('- 投标文件目录.md：已生成的投标文件完整目录（含技术正文、工程附表与商务章节），用于判断整本投标文件会反复用到哪些统一口径。');
  if (input.hasSectionHint) lines.push('- 标段说明.md：本次投标范围，只关注该范围内的事实。');
  if (input.knowledgeCount > 0) lines.push('- 参考知识库/条目-*.md：补充已有大项的具体内容。');
  if (input.hasOriginalPlan) lines.push('- 原方案.md：用户上传的优化扩写底稿，补充已有大项的具体内容。');
  if (input.credentialSections.length) {
    lines.push(`- ${CREDENTIAL_FACTS_FILE}：投标人资信库中的${input.credentialSections.join('、')}，用于确定投标人自身的事实。`);
  }
  lines.push('- 材料说明.md：本次实际提供的文件清单，与上述用途一致。');
  return lines.join('\n');
}

function buildGlobalFactsPrompt(input: {
  fileCatalog: string;
  hasKnowledge: boolean;
  hasOriginalPlan: boolean;
  credentialSections: string[];
  globalFactsMode: 'fabricate' | 'placeholder' | 'omit';
}): string {
  const supplementNames = [
    input.hasKnowledge ? '知识库' : '',
    input.hasOriginalPlan ? '原方案' : '',
  ].filter(Boolean);
  const principles = [
    '1. 先根据招标文件（含招标公告、须知前附表、合同条款、技术/服务要求等全部章节）、项目概述、招标解析结果和投标文件目录，确定全部全局事实大项（id、title）。全局事实同时服务整本投标文件的技术正文、工程附表与商务响应文件，凡整本投标文件需要统一确定性口径的事项都必须建项；招标文件有多份时要综合全部招标原文，不要漏项。',
    `2. 再为每个大项填写 content。优先使用招标文件和招标解析结果中的明确值${supplementNames.length ? `；然后再用${supplementNames.join('、')}补充这些已有大项的具体内容` : ''}。`,
    ...(supplementNames.length ? [`3. ${supplementNames.join('和')}只用于补充已有大项的 content，不要靠它们新增大项。`] : []),
    '4. 全局事实不是招标要求摘录、评分规则或待办清单，而是整本投标文件要统一采用的确定性事实、响应设定、承诺口径或执行安排。材料给出的是要求或约束时，不要原样摘录要求句，应转写为本投标文件统一口径。',
    '5. 每条 content 只写简体中文短 bullet，回答“整本投标文件遇到这个事项时统一写什么”。不写分析过程、来源说明、风险提示、正文草稿，也不编造具体投标报价金额。',
    '6. 期限与工期独立必出规则：凡招标文件中存在工期（总工期、施工周期、计划开竣工日期、合同履行期限）、交货期、服务期/运维期、质保期/缺陷责任期/保修期、投标有效期要求的，必须逐类独立输出，绝不得用保修期、缺陷责任期或运维期替代工期。',
    '7. 项目团队总人数与分岗定额算术闭合口径：团队总人数必须等于各岗位配备人数之和。',
    '8. 材料较长时，先结合章节结构分段检查，再用 grep 定位具体事实和关联条款；多份招标材料分别跟踪已处理范围。',
    ...(input.hasKnowledge ? ['9. 用参考知识库补充已有大项的具体内容，不要仅因知识库出现新话题就新增大项。'] : []),
    ...(input.hasOriginalPlan ? ['10. 用原方案补充已有大项的具体内容；原方案与招标明确事实冲突时，原方案已落地的安排优先替换对应 bullet。不要仅因原方案出现新话题就新增大项。'] : []),
    ...(input.credentialSections.includes('基本信息') ? [`${input.hasOriginalPlan ? 11 : 10}. 投标人名称等企业事实取 ${CREDENTIAL_FACTS_FILE} 基本信息中的原值，不改写。`] : []),
    ...(input.credentialSections.includes('员工') ? [`${input.hasOriginalPlan ? 12 : 11}. 项目经理、技术负责人等项目角色，按招标文件对岗位的资格要求从 ${CREDENTIAL_FACTS_FILE} 的员工中选人，写真实姓名和职称；没有符合要求的员工时，按“缺具体值时的写法”处理。`] : []),
  ];
  return [
    '请只在当前工作目录内工作。已有材料足以判断时自主执行，不要调用 ask-user。',
    `任务：整理整本投标文件（含技术正文、工程附表与商务响应文件）必须统一采用的全局事实变量，写入 ${GLOBAL_FACTS_AGENT_OUTPUT_FILE}。`,
    '',
    '材料用途：',
    input.fileCatalog,
    '',
    '工作原则：',
    principles.join('\n'),
    '',
    '缺具体值时的写法：',
    buildMissingValueRule(input.globalFactsMode),
    '',
    '输出：',
    `1. 最终结果写入 ${GLOBAL_FACTS_AGENT_OUTPUT_FILE}，必须是纯 JSON，不要 Markdown 代码块。`,
    '2. 根对象只有 groups；每项包含 id、title、content。',
    '3. 程序已为该文件预置 Schema，可用 json-validation 自查，只传 file_path。确认全部工作完成时，在最后一次成功的写入或修改中传 task_complete=true；结束后程序统一校验，不通过会退回问题清单继续修复。',
    '',
    '格式示意：',
    `{
  "groups": [
    {
      "id": "project_team",
      "title": "项目角色变量",
      "content": "- 项目经理：按招标文件对该岗位的要求配备。\\n- 技术负责人：按招标文件对该岗位的要求配备。"
    }
  ]
}`,
  ].join('\n');
}

function buildRepairPrompt(basePrompt: string, issues: Array<{ message: string }>, guidance?: string): string {
  const lines = [
    `上次输出未通过程序校验，请读取当前工作区的 ${GLOBAL_FACTS_AGENT_OUTPUT_FILE} 并修复后重新写入完整 JSON。`,
    '本轮待修复问题：',
    ...(issues.length ? issues.map((issue, index) => `${index + 1}. ${issue.message}`) : ['（程序未返回具体问题，请核对输出格式与必需字段。）']),
    '保留已完成且正确的内容；不要只解释，必须把完整结果写入目标文件。',
  ];
  if (guidance) lines.push('', guidance);
  lines.push('', '原任务要求：', basePrompt);
  return lines.join('\n');
}

function createAgentBusyError(): Error {
  const error = new Error('Agent 正在处理其他任务，请稍后重新生成或重试全局事实设定。') as Error & { code?: string };
  error.code = 'AGENT_BUSY';
  return error;
}

export async function runGlobalFactsWithAgentV2(deps: GlobalFactsAgentV2Deps): Promise<GlobalFactsAgentV2Result> {
  const { workspaceStore, payload, log } = deps;
  const storedPlan = (await workspaceStore.loadTechnicalPlan()) || {};
  const tenderMarkdown = await workspaceStore.readTenderMarkdown();
  if (!String(tenderMarkdown || '').trim()) throw new Error('请先上传招标文件，再生成全局事实');
  const outlineData = storedPlan.outlineData as { outline?: unknown[] } | null;
  if (!outlineData?.outline?.length) throw new Error('请先生成目录，再生成全局事实');

  const isExpansionWorkflow = storedPlan.workflowKind === 'existing-plan-expansion';
  let originalPlanMarkdown = '';
  if (isExpansionWorkflow) {
    if (!storedPlan.originalPlanFile) throw new Error('请先上传原方案，再生成全局事实');
    if (typeof workspaceStore.readOriginalPlanMarkdown !== 'function') throw new Error('原方案读取服务尚未初始化');
    originalPlanMarkdown = String(await workspaceStore.readOriginalPlanMarkdown() || '').trim();
    if (!originalPlanMarkdown) throw new Error('请先上传原方案，再生成全局事实');
  }

  const referenceIds = normalizeReferenceDocumentIds(storedPlan);
  const knowledgeItems: KnowledgeItem[] = referenceIds.length
    ? await loadKnowledgeItems(deps.knowledgeBaseService, referenceIds, log)
    : [];
  if (!referenceIds.length) await log('未选择参考知识库。', 8);
  await log('正在准备全局事实 Agent V2 工作区材料。', 12);

  const tenderFiles = (Array.isArray(storedPlan.tenderFiles) ? storedPlan.tenderFiles : []) as Array<Record<string, unknown>>;
  const tenderFile = (storedPlan.tenderFile as { selectedSectionId?: string; fileName?: string } | undefined) || {};
  const selectedSectionId = tenderFile.selectedSectionId;
  const usingWorkingCopy = storedPlan.bidSectionMode === 'multiple' && Boolean(selectedSectionId);
  const files: Array<{ path: string; content: string }> = [];
  const tenderPaths: string[] = [];
  if (usingWorkingCopy) {
    const filePath = '招标文件/招标文件-当前投标范围.md';
    files.push({ path: filePath, content: tenderMarkdown });
    tenderPaths.push(filePath);
  } else {
    let readAnySource = false;
    if (typeof workspaceStore.readTenderSourceMarkdown === 'function') {
      for (let index = 0; index < tenderFiles.length; index += 1) {
        const file = tenderFiles[index];
        const sourceId = singleLine(file?.id);
        if (!sourceId) continue;
        try {
          const markdown = String(await workspaceStore.readTenderSourceMarkdown(sourceId) || '').trim();
          if (!markdown) continue;
          const filePath = `招标文件/招标文件-${padIndex(index)}-${sanitizeFileName(file?.fileName, `招标文件${index + 1}`)}.md`;
          files.push({ path: filePath, content: markdown });
          tenderPaths.push(filePath);
          readAnySource = true;
        } catch {
          /* 单个原件读取失败时继续尝试其他原件/工作副本 */
        }
      }
    }
    if (!readAnySource) {
      const filePath = '招标文件/招标文件.md';
      files.push({ path: filePath, content: tenderMarkdown });
      tenderPaths.push(filePath);
    }
  }
  files.push({ path: '项目概述.md', content: String(storedPlan.projectOverview || '').trim() || '未提供项目概述。' });
  files.push({ path: '招标解析结果.md', content: formatBidAnalysisFactsForPrompt(storedPlan) });
  files.push({ path: '投标文件目录.md', content: formatOutlineForPrompt(outlineData.outline || []) });

  const sections = (storedPlan.bidSections as Array<Record<string, unknown>> | undefined) || [];
  const selectedSection = selectedSectionId ? sections.find((section) => section.id === selectedSectionId) || null : null;
  const sectionHint = usingWorkingCopy
    ? buildBidSectionContextHint(selectedSection, { hasSelectedSection: true })
    : '';
  if (sectionHint) files.push({ path: '标段说明.md', content: sectionHint });
  knowledgeItems.forEach((item, index) => {
    files.push({ path: `参考知识库/条目-${index + 1}.md`, content: formatKnowledgeItemFile(item) });
  });
  if (originalPlanMarkdown) files.push({ path: '原方案.md', content: originalPlanMarkdown });

  let credentialSections: string[] = [];
  try {
    const credentialSnapshot = await loadCredentialSnapshot(deps.prisma);
    const allCredentialFacts = buildCredentialFacts(credentialSnapshot);
    const selected = Array.isArray(payload.credential_sections)
      ? payload.credential_sections.map((item) => String(item))
      : undefined;
    const credentialFacts = selectCredentialFactSections(allCredentialFacts, selected);
    credentialSections = Object.keys(credentialFacts);
    if (credentialSections.length) {
      files.push({ path: CREDENTIAL_FACTS_FILE, content: `${JSON.stringify(credentialFacts, null, 2)}\n` });
      await log(`已读取资信库可引用事实：${credentialSections.join('、')}。`, 12);
    }
  } catch (error) {
    await log(`读取资信库失败，本次跳过资信事实注入：${(error as Error)?.message || String(error)}`, 12);
  }

  const fileCatalog = buildFileCatalog({
    tenderPaths,
    isWorkingCopy: usingWorkingCopy,
    hasSectionHint: Boolean(sectionHint),
    knowledgeCount: knowledgeItems.length,
    hasOriginalPlan: Boolean(originalPlanMarkdown),
    credentialSections,
  });
  files.push({
    path: '材料说明.md',
    content: `本次任务实际提供的材料如下。只使用这些文件，不要猜测未提供的材料。\n\n${fileCatalog}`,
  });
  const globalFactsMode = normalizeGlobalFactsMode(
    payload.globalFactsMode ?? payload.global_facts_mode ?? storedPlan.globalFactsMode,
  );
  const basePrompt = buildGlobalFactsPrompt({
    fileCatalog,
    hasKnowledge: knowledgeItems.length > 0,
    hasOriginalPlan: Boolean(originalPlanMarkdown),
    credentialSections,
    globalFactsMode,
  });
  const requireDuration = sourceRequiresDurationFact(`${tenderMarkdown}\n${String(storedPlan.projectOverview || '')}`);

  let persistentTaskReady = false;
  let persistentTaskState: PersistentAgentTaskState | null = null;
  // 持久 Session 按项目隔离，避免多项目共用同一个业务 key 续跑时串用会话/工作区。
  const persistentKey = `${GLOBAL_FACTS_AGENT_TASK_KEY}-p${deps.projectId}`;
  const runAgent = async (prompt: string, resumed: boolean): Promise<string> => {
    const existing = !persistentTaskReady ? loadPersistentAgentTask(persistentKey) : null;
    persistentTaskState = existing?.state || persistentTaskState;
    const hasSession = Boolean(persistentTaskState?.session_file);
    const sameRun = Boolean(existing && hasSession && String(existing.state.task_id || '') === deps.taskId);
    const mode: 'create' | 'resume' = (persistentTaskReady || sameRun || (resumed && existing && hasSession)) ? 'resume' : 'create';
    let validatedContent = '';
    const result = await deps.agentService.runTask({
      task_id: deps.taskId,
      title: '全局事实变量生成（Agent V2）',
      prompt,
      output_file: GLOBAL_FACTS_AGENT_OUTPUT_FILE,
      files,
      timeout_ms: GLOBAL_FACTS_AGENT_TIMEOUT_MS,
      max_retries: 0,
      signal: deps.signal,
      persistent_task: {
        task_key: persistentKey,
        mode,
        initial_stage: 'global-facts',
      },
      json_validation_schemas: { [GLOBAL_FACTS_AGENT_OUTPUT_FILE]: GLOBAL_FACTS_AGENT_JSON_SCHEMA },
      validateOutput: (candidate) => {
        validatedContent = String(candidate?.output_content || candidate?.assistant_text || '').trim();
        return validatedContent;
      },
    });
    if (isAgentBusyResult(result)) throw createAgentBusyError();
    persistentTaskReady = true;
    const content = String(result?.output_content || result?.assistant_text || validatedContent || '').trim();
    if (!content) throw new Error('Agent 未返回全局事实结果');
    return content;
  };

  const v2 = await runAgentV2Task<{ content: string; groups?: GlobalFactGroup[] }>({
    agentService: deps.agentService,
    projectId: deps.projectId,
    taskType: 'global-facts-generation',
    taskId: deps.taskId,
    title: '全局事实变量生成',
    signal: deps.signal,
    store: deps.store,
    resume: deps.resume,
    maxRepairRounds: deps.maxRepairRounds ?? 2,
    maxDiagnosticRounds: deps.maxDiagnosticRounds ?? 2,
    execute: async ({ repairIssues, guidance, resumed }) => {
      const prompt = repairIssues.length
        ? buildRepairPrompt(basePrompt, repairIssues, guidance)
        : [basePrompt, guidance].filter(Boolean).join('\n\n');
      const content = await runAgent(prompt, resumed);
      return { value: { content }, businessStage: '全局事实整理' };
    },
    repair: async ({ repairIssues, guidance, resumed }) => {
      const prompt = buildRepairPrompt(basePrompt, repairIssues, guidance);
      const content = await runAgent(prompt, resumed);
      return { value: { content }, businessStage: '全局事实校验修复' };
    },
    validate: (output) => {
      try {
        const raw = output?.content ?? '';
        const parsed = parseJsonObject(raw);
        const normalized = normalizeGlobalFactsResponse(parsed);
        validateGlobalFactsResponse(normalized);
        validateGlobalFactsMinimumQuality(normalized.groups, { requireDuration });
        return { value: { content: raw, groups: normalized.groups }, issues: [] };
      } catch (error) {
        return {
          issues: [{ severity: 'blocking', message: `全局事实输出校验失败：${(error as Error)?.message || String(error)}` }],
        };
      }
    },
    fallback: async () => ({ content: '', groups: await deps.fallback() }),
    onState: deps.onState,
    onLog: async (message, state) => {
      await log(`Agent V2：${message}`, getAgentV2Progress(state));
    },
  });
  const groups = v2.value.groups || [];
  if (!groups.length) throw new Error('Agent V2 全局事实结果为空');
  return { groups, state: v2.state, degraded: v2.degraded };
}

export { summarizeAgentV2State };
