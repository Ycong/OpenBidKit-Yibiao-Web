// Web 版材料目录（移植自桌面 materialCatalog.cjs 的通用文件收集/挂载能力）。
// 先覆盖正文/目录阶段已具备读取来源的只读输入材料；运行时商务/知识库等材料后续按消费者逐步登记。
// Agent 工作区文件路径与桌面保持一致（材料/招标附表原表二维结构.json 等）。
import fs from 'node:fs';
import path from 'node:path';
import {
  formatBidAnalysisFactsForPrompt,
  formatBidKeyInfoForPrompt,
  formatGlobalFactsForPrompt,
} from '../tasks/utils/contentGenerationHelpers';
import { buildOutlineInput, numberOutline } from './outlineNodeClassification';
import type { AppendixSpecs } from './appendixSpecs';

export interface MaterialCatalogStore {
  loadTechnicalPlan(): Promise<Record<string, any>>;
  readAppendixSpecs?(): Promise<Record<string, any>>;
  readTenderMarkdown?(): Promise<string>;
  readPricedBoqMarkdown?(): Promise<string>;
}

export interface MaterialWorkspaceFile {
  path: string;
  content: string;
}

export interface MaterialCollectOptions {
  targetNodeIds?: string[];
  includeMarkdown?: boolean;
}

const BUSINESS_ANALYSIS_REFERENCES = [
  { id: 'responseFileRequirements', label: '响应文件要求' },
  { id: 'businessScoring', label: '商务评分要求' },
  { id: 'qualificationReview', label: '资格性审查' },
  { id: 'complianceCheck', label: '符合性检查' },
  { id: 'keyInfo', label: '投标关键节点' },
  { id: 'agentInfo', label: '代理机构信息' },
  { id: 'signingProcess', label: '合同授予与签订' },
  { id: 'discardedBids', label: '无效标与废标项' },
];

const ANALYSIS_TASK_LABELS: Array<[string, string]> = [
  ['responseFileRequirements', '响应文件要求'],
  ['techRequirements', '技术要求'],
  ['deliveryAndServiceRequirements', '交货和服务要求'],
  ['complianceCheck', '符合性检查'],
  ['discardedBids', '无效标与废标项'],
];

function textOf(value: unknown): string {
  return String(value ?? '').trim();
}

function taskContent(tasks: Record<string, any>, taskId: string): string {
  const task = tasks?.[taskId];
  return task?.status === 'success' ? textOf(task.content) : '';
}

function formatBusinessAnalysisReferences(tasks: Record<string, any>): string {
  return BUSINESS_ANALYSIS_REFERENCES
    .map(({ id, label }) => taskContent(tasks, id) ? `## ${label}\n${taskContent(tasks, id)}` : '')
    .filter(Boolean)
    .join('\n\n');
}

function buildBidRequirementsText(plan: Record<string, any>): string {
  const tasks = (plan?.bidAnalysisTasks || {}) as Record<string, any>;
  const blocks = ANALYSIS_TASK_LABELS
    .map(([taskId, label]) => taskContent(tasks, taskId) ? `## ${label}\n${taskContent(tasks, taskId)}` : '')
    .filter(Boolean);
  if (!blocks.length && textOf(plan?.techRequirements)) {
    blocks.push(`## 技术要求\n${textOf(plan.techRequirements)}`);
  }
  return blocks.join('\n\n');
}

function ensureInsideWorkspace(rootDir: string, relativePath: string): string {
  const root = path.resolve(rootDir);
  const relative = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`材料路径超出工作区：${relativePath}`);
  }
  return target;
}

function writeFileAtomic(targetPath: string, content: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, targetPath);
}

/**
 * 创建项目材料目录。所有读取均实时委托给项目 store，文件收集结果每次按最新状态生成。
 */
export function createMaterialCatalog({ store }: { store: MaterialCatalogStore }) {
  async function readPlan(): Promise<Record<string, any>> {
    return (await store.loadTechnicalPlan()) || {};
  }

  async function readAppendixSpecs(): Promise<AppendixSpecs> {
    if (typeof store.readAppendixSpecs !== 'function') return {};
    const specs = await store.readAppendixSpecs().catch(() => ({}));
    return specs && typeof specs === 'object' && !Array.isArray(specs) ? specs as AppendixSpecs : {};
  }

  const definitions: Record<string, {
    has: () => Promise<boolean>;
    read: (options?: MaterialCollectOptions) => Promise<any>;
    collectFiles: (options?: MaterialCollectOptions) => Promise<MaterialWorkspaceFile[]>;
  }> = {
    'tender.markdown': {
      has: async () => Boolean(await store.readTenderMarkdown?.().catch(() => '')),
      read: async () => textOf(await store.readTenderMarkdown?.().catch(() => '')) || '未提供',
      collectFiles: async () => {
        const markdown = textOf(await store.readTenderMarkdown?.().catch(() => '')) || '未提供';
        return [{ path: '材料/招标文件原文.md', content: `${markdown}\n` }];
      },
    },
    'tender.originals': {
      has: async () => Object.keys(await readAppendixSpecs()).length > 0,
      read: async () => ({ appendixSpecs: await readAppendixSpecs() }),
      collectFiles: async (options = {}) => {
        const specs = await readAppendixSpecs();
        const targetIds = Array.isArray(options.targetNodeIds) && options.targetNodeIds.length
          ? new Set(options.targetNodeIds)
          : null;
        const scopedSpecs = targetIds
          ? Object.fromEntries(Object.entries(specs).filter(([id]) => targetIds.has(id)))
          : specs;
        return [{
          path: '材料/招标附表原表二维结构.json',
          content: `${JSON.stringify(scopedSpecs, null, 2)}\n`,
        }];
      },
    },
    'tender.analysis': {
      has: async () => {
        const plan = await readPlan();
        const projectOverview = textOf(plan?.outlineData?.project_overview || plan.projectOverview);
        return Boolean(projectOverview)
          || Object.values(plan?.bidAnalysisTasks || {}).some((task: any) => task?.status === 'success' && textOf(task.content));
      },
      read: async () => {
        const plan = await readPlan();
        const projectOverview = textOf(plan?.outlineData?.project_overview || plan.projectOverview);
        const bidAnalysisFactsText = formatBidAnalysisFactsForPrompt(plan);
        const bidKeyInfoText = formatBidKeyInfoForPrompt(projectOverview, bidAnalysisFactsText);
        const bidRequirementsText = buildBidRequirementsText(plan);
        const businessRequirementsText = formatBusinessAnalysisReferences(plan?.bidAnalysisTasks || {});
        const tasks = plan?.bidAnalysisTasks || {};
        return {
          projectOverview,
          bidAnalysisFactsText,
          bidKeyInfoText,
          bidRequirementsText,
          businessRequirementsText,
          scoringReferences: {
            technical: taskContent(tasks, 'techRequirements'),
            business: taskContent(tasks, 'businessScoring'),
          },
        };
      },
      collectFiles: async () => {
        const data = await definitions['tender.analysis'].read();
        const combined = [data.bidKeyInfoText, data.bidRequirementsText, data.businessRequirementsText]
          .filter(Boolean)
          .join('\n\n') || '未提供';
        const files: MaterialWorkspaceFile[] = [
          { path: '材料/招标关键信息与评分要求.md', content: `${combined}\n` },
        ];
        if (data.scoringReferences.technical) {
          files.push({ path: '材料/技术评分要求.md', content: `${data.scoringReferences.technical}\n` });
        }
        if (data.scoringReferences.business) {
          files.push({ path: '材料/商务评分要求.md', content: `${data.scoringReferences.business}\n` });
        }
        return files;
      },
    },
    'project.settings': {
      has: async () => Boolean(await readPlan()),
      read: async () => {
        const plan = await readPlan();
        return {
          bidSectionMode: plan.bidSectionMode || 'single',
          selectedBidSection: (plan.bidSections || []).find?.((item: any) => item?.selected) || null,
          darkBidMode: plan.darkBidMode || null,
          isDarkBid: plan.darkBidMode === 'dark',
          globalFactsMode: plan.globalFactsMode || 'fabricate',
          outlineMode: plan.outlineMode || 'standalone-technical',
          outlineExpansionMode: plan.outlineExpansionMode || 'ai-complement',
          wordControl: plan.outlineWordControlSnapshot || plan.outlineWordControlOptions || { minimumWords: 0, maximumWords: 0, sectionWords: 0 },
          contentGenerationOptions: plan.contentGenerationOptions || {},
          exportTemplateId: plan.exportTemplateId || '',
        };
      },
      collectFiles: async () => {
        const settings = await definitions['project.settings'].read();
        return [{
          path: '材料/项目属性与生成配置.json',
          content: `${JSON.stringify(settings, null, 2)}\n`,
        }];
      },
    },
    'outline.tree': {
      has: async () => Boolean((await readPlan())?.outlineData?.outline?.length),
      read: async () => {
        const raw = (await readPlan())?.outlineData?.outline || [];
        const outline = numberOutline(Array.isArray(raw) ? raw : []) as Array<Record<string, any>>;
        return { outline, markdown: buildOutlineInput(outline) };
      },
      collectFiles: async () => {
        const data = await definitions['outline.tree'].read();
        return [
          { path: '材料/投标文件目录.json', content: `${JSON.stringify({ outline: data.outline }, null, 2)}\n` },
          { path: '材料/投标文件目录.md', content: `${data.markdown}\n` },
        ];
      },
    },
    'facts.global': {
      has: async () => {
        const plan = await readPlan();
        return plan?.globalFactsTask?.status === 'success' && Boolean(formatGlobalFactsForPrompt(plan?.globalFacts).trim());
      },
      read: async () => {
        const plan = await readPlan();
        return {
          groups: plan?.globalFacts || [],
          globalFactsMode: plan?.globalFactsMode || 'fabricate',
          markdown: formatGlobalFactsForPrompt(plan?.globalFacts || []),
        };
      },
      collectFiles: async () => {
        const { markdown } = await definitions['facts.global'].read();
        return markdown ? [{ path: '材料/全局事实设定.md', content: `${markdown}\n` }] : [];
      },
    },
    'uploads.priced_boq': {
      has: async () => {
        const plan = await readPlan();
        return Boolean(plan?.pricedBoqFile) || Boolean(textOf(await store.readPricedBoqMarkdown?.().catch(() => '')));
      },
      read: async () => {
        const plan = await readPlan();
        return {
          file: plan?.pricedBoqFile || null,
          markdown: await store.readPricedBoqMarkdown?.().catch(() => '') || '',
        };
      },
      collectFiles: async () => {
        const data = await definitions['uploads.priced_boq'].read();
        if (!data.file && !textOf(data.markdown)) return [];
        const fileName = textOf(data.file?.fileName || data.file?.name || 'priced-boq');
        return [
          { path: '材料/已上传已标价工程量清单.md', content: `${textOf(data.markdown) || '未提取到文本'}\n` },
          { path: '材料/已上传已标价工程量清单信息.json', content: `${JSON.stringify({ fileName }, null, 2)}\n` },
        ];
      },
    },
  };

  function requireDefinition(materialId: string) {
    const definition = definitions[materialId];
    if (!definition) throw new Error(`未注册的材料 ID：${materialId}`);
    return definition;
  }

  async function collectWorkspaceFiles(materialIds: string[] = [], options: MaterialCollectOptions = {}): Promise<MaterialWorkspaceFile[]> {
    const fileMap = new Map<string, string>();
    for (const materialId of materialIds) {
      const produced = await requireDefinition(materialId).collectFiles(options);
      for (const file of produced || []) {
        fileMap.set(String(file.path).replace(/\\/g, '/'), String(file.content ?? ''));
      }
    }
    return [...fileMap.entries()].map(([filePath, content]) => ({ path: filePath, content }));
  }

  async function mountToWorkspace(materialIds: string[], targetWorkspaceDir: string, options: MaterialCollectOptions = {}): Promise<MaterialWorkspaceFile[]> {
    fs.mkdirSync(targetWorkspaceDir, { recursive: true });
    const files = await collectWorkspaceFiles(materialIds, options);
    for (const file of files) {
      writeFileAtomic(ensureInsideWorkspace(targetWorkspaceDir, file.path), file.content);
    }
    return files;
  }

  return {
    MATERIAL_IDS: Object.keys(definitions),
    has: async (materialId: string) => Boolean(await requireDefinition(materialId).has()),
    read: async (materialId: string, options: MaterialCollectOptions = {}) => requireDefinition(materialId).read(options),
    collectWorkspaceFiles,
    mountToWorkspace,
  };
}
