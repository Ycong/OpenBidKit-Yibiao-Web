// 12-22 新正文框架（Web 适配层，移植自桌面 contentRules/ + contentScheduler 的声明与调度口径）。
//
// 桌面版把正文生成拆成「分类规则（rule-page/template-fill/ai-generate…）+ 固定流程
// （原方案还原/一致性审计/去表格/商务回填/格式自检/逐节转 Word）」并由声明式规则解析任务图。
// Web 旧 runner（content-generation.ts 约 4100 行）把这些阶段写成一个单函数，难以扩展。
//
// 本目录是逐步迁移的适配层：
//  - rules.ts    声明式规则（与桌面 contentRules 同口径，业务表额外模式为 Web 适配器补充）；
//  - planner.ts  由声明 + 项目上下文生成 Task 图并拓扑排序（纯函数，可测试）；
//  - v2Runner.ts 用 Web 现有实现执行 v2 计划；不支持的场景在预检直接回退旧 runner（不改产物）。
//
// 开关/迁移策略：
//  - 默认仍走旧 runner（完全兼容现有行为）；
//  - 显式传入 payload.contentFramework = 'v2'（或项目 contentGenerationOptions.contentFramework='v2'）才启用；
//  - 启用后若项目含旧 runner 独有阶段（字数控制/一致性 Agent 修复/单节修改等）
//    预检回退旧 runner，并在日志说明原因；
//  - 旧 runner 也保留：v2 任何预检失败都不会写入数据。
import { BUSINESS_TABLE_CONTENT_MODES } from '../../technical-plan/businessTables';

export type FrameworkOutputKind = 'section-markdown' | 'business-table' | 'business-template' | 'none';

export interface FrameworkFlowFlags {
  needsRestoredDraft: boolean;
  joinAudit: boolean;
  joinTableCleanup: boolean;
  joinLayoutCheck: boolean;
}

export interface FrameworkCategoryDeclaration {
  contentMode: string;
  label: string;
  ruleSource: 'builtin' | 'web-adapter';
  executorType: 'ai' | 'business-table' | 'template-fill' | 'export-only';
  outputKind: FrameworkOutputKind;
  flowFlags: FrameworkFlowFlags;
  requiredFacts?: string[];
  producedFacts?: string[];
}

const NO_FLOW_FLAGS: FrameworkFlowFlags = {
  needsRestoredDraft: false, joinAudit: false, joinTableCleanup: false, joinLayoutCheck: true,
};

const AI_FLOW_FLAGS: FrameworkFlowFlags = {
  needsRestoredDraft: true, joinAudit: true, joinTableCleanup: true, joinLayoutCheck: true,
};

function businessMode(mode: string, label: string): FrameworkCategoryDeclaration {
  return {
    contentMode: mode,
    label,
    ruleSource: 'web-adapter',
    executorType: 'business-table',
    outputKind: 'business-table',
    flowFlags: { ...NO_FLOW_FLAGS },
  };
}

/** 内置分类声明（与桌面 aiGenerate/templateFill/rulePage/exportOnly 同口径；业务表为 Web 补充）。 */
export const FRAMEWORK_CATEGORY_DECLARATIONS: FrameworkCategoryDeclaration[] = [
  {
    contentMode: 'ai-generate', label: 'AI 生成正文', ruleSource: 'builtin', executorType: 'ai',
    outputKind: 'section-markdown', flowFlags: { ...AI_FLOW_FLAGS },
  },
  {
    contentMode: 'engineering-appendix', label: '工程附表', ruleSource: 'builtin', executorType: 'ai',
    outputKind: 'section-markdown',
    // 工程附表按招标原件原表规格生成结构化表格：不走原方案还原/覆盖审计，不去表格、不做留白补写，但参与一致性审计。
    flowFlags: { needsRestoredDraft: false, joinAudit: true, joinTableCleanup: false, joinLayoutCheck: false },
  },
  {
    contentMode: 'rule-page', label: '规则和页码', ruleSource: 'builtin', executorType: 'business-table',
    outputKind: 'business-table', flowFlags: { ...NO_FLOW_FLAGS },
  },
  {
    contentMode: 'template-fill', label: '商务模板填写', ruleSource: 'builtin', executorType: 'template-fill',
    outputKind: 'business-template', flowFlags: { ...NO_FLOW_FLAGS, joinLayoutCheck: false },
  },
  businessMode('priced-boq', '已标价工程量清单'),
  businessMode('bid-opening-summary', '开标一览表'),
  businessMode('itemized-pricing', '开标分项一览表'),
  businessMode('energy-eco-list', '节能环保清单'),
  businessMode('product-config-list', '产品配置清单'),
  {
    contentMode: 'directory-generate', label: '目录生成', ruleSource: 'builtin', executorType: 'export-only',
    outputKind: 'none', flowFlags: { needsRestoredDraft: false, joinAudit: false, joinTableCleanup: false, joinLayoutCheck: false },
  },
  {
    contentMode: 'manual-fill', label: '人工填写', ruleSource: 'builtin', executorType: 'export-only',
    outputKind: 'none', flowFlags: { needsRestoredDraft: false, joinAudit: false, joinTableCleanup: false, joinLayoutCheck: false },
  },
];

export const FRAMEWORK_CATEGORY_MAP: Map<string, FrameworkCategoryDeclaration> = new Map(
  FRAMEWORK_CATEGORY_DECLARATIONS.map((decl) => [decl.contentMode, decl]),
);

/** 旧目录中的兜底模式（point-to-point/other/bid-letter 等）按 AI 生成处理（与 Web 旧 runner 一致）。 */
export function resolveCategoryDeclaration(contentMode: string): FrameworkCategoryDeclaration {
  const mode = String(contentMode || '').trim();
  return FRAMEWORK_CATEGORY_MAP.get(mode) || {
    contentMode: mode || 'ai-generate',
    label: mode || '正文',
    ruleSource: 'web-adapter',
    executorType: mode === 'manual-fill' || mode === 'directory-generate' ? 'export-only' : 'ai',
    outputKind: 'section-markdown',
    flowFlags: { ...AI_FLOW_FLAGS },
  };
}

export interface FrameworkLeaf {
  id: string;
  title: string;
  contentMode: string;
}

export interface FrameworkProjectContext {
  mode: 'normal';
  hasOriginalPlan: boolean;
  hasRestoredDrafts: boolean;
  hasBidTemplate: boolean;
  tableRequirement: string;
  enableConsistencyAudit: boolean;
  /** 是否启用原方案覆盖审计：普通修复与 Agent 修复均由 v2 执行。 */
  enableOriginalPlanCoverageAudit?: boolean;
  layoutCheck: boolean;
}

export interface FrameworkPlanTask {
  taskId: string;
  kind: 'category' | 'flow';
  ruleId: string;
  label: string;
  executorType: string;
  outputKind: FrameworkOutputKind;
  targetNodeIds: string[];
  dependsOnTaskIds: string[];
  flowFlags?: FrameworkFlowFlags;
}

export interface FrameworkScheduleResolution {
  enabled: boolean;
  targetNodeIds: string[];
  dependsOnTaskIds: string[];
  blocksCategoryTaskIds?: string[];
}

export const FRAMEWORK_FIXED_FLOWS: Array<{
  flowId: string;
  label: string;
  resolveSchedule: (ctx: {
    projectContext: FrameworkProjectContext;
    categoryTasks: FrameworkPlanTask[];
    priorFlowTasks: FrameworkPlanTask[];
  }) => FrameworkScheduleResolution;
}> = [
  {
    flowId: 'flow:restore', label: '原方案还原',
    resolveSchedule({ projectContext, categoryTasks }) {
      const cats = categoryTasks.filter((task) => task.flowFlags?.needsRestoredDraft === true);
      const enabled = projectContext.mode === 'normal' && projectContext.hasOriginalPlan
        && !projectContext.hasRestoredDrafts && cats.length > 0;
      return {
        enabled,
        targetNodeIds: enabled ? [...new Set(cats.flatMap((task) => task.targetNodeIds))] : [],
        dependsOnTaskIds: [],
        blocksCategoryTaskIds: enabled ? cats.map((task) => task.taskId) : [],
      };
    },
  },
  {
    flowId: 'flow:original-coverage', label: '原方案覆盖审计',
    resolveSchedule({ projectContext, categoryTasks }) {
      const cats = categoryTasks.filter((task) => task.flowFlags?.needsRestoredDraft === true);
      const enabled = projectContext.mode === 'normal' && projectContext.hasOriginalPlan
        && projectContext.enableOriginalPlanCoverageAudit === true && cats.length > 0;
      return {
        enabled,
        targetNodeIds: enabled ? [...new Set(cats.flatMap((task) => task.targetNodeIds))] : [],
        dependsOnTaskIds: enabled ? cats.map((task) => task.taskId) : [],
      };
    },
  },
  {
    flowId: 'flow:audit', label: '一致性审计',
    resolveSchedule({ projectContext, categoryTasks, priorFlowTasks }) {
      const cats = categoryTasks.filter((task) => task.flowFlags?.joinAudit === true);
      const enabled = projectContext.mode === 'normal' && projectContext.enableConsistencyAudit && cats.length > 0;
      const coverageFlow = priorFlowTasks.find((flow) => flow.taskId === 'flow:original-coverage');
      return {
        enabled,
        targetNodeIds: enabled ? [...new Set(cats.flatMap((task) => task.targetNodeIds))] : [],
        dependsOnTaskIds: enabled
          ? (coverageFlow ? [coverageFlow.taskId] : cats.map((task) => task.taskId))
          : [],
      };
    },
  },
  {
    flowId: 'flow:table-cleanup', label: '去表格',
    resolveSchedule({ projectContext, categoryTasks, priorFlowTasks }) {
      const cats = categoryTasks.filter((task) => task.flowFlags?.joinTableCleanup === true);
      const enabled = projectContext.mode === 'normal' && projectContext.tableRequirement === 'none' && cats.length > 0;
      const auditFlow = priorFlowTasks.find((flow) => flow.taskId === 'flow:audit');
      const coverageFlow = priorFlowTasks.find((flow) => flow.taskId === 'flow:original-coverage');
      return {
        enabled,
        targetNodeIds: enabled ? [...new Set(cats.flatMap((task) => task.targetNodeIds))] : [],
        dependsOnTaskIds: enabled
          ? (auditFlow ? [auditFlow.taskId] : coverageFlow ? [coverageFlow.taskId] : cats.map((task) => task.taskId))
          : [],
      };
    },
  },
  {
    flowId: 'flow:business-render', label: '商务确认与回填',
    resolveSchedule({ projectContext, categoryTasks }) {
      const cats = categoryTasks.filter((task) => task.outputKind === 'business-template');
      const enabled = projectContext.mode === 'normal' && projectContext.hasBidTemplate && cats.length > 0;
      return {
        enabled,
        targetNodeIds: enabled ? [...new Set(cats.flatMap((task) => task.targetNodeIds))] : [],
        dependsOnTaskIds: enabled ? cats.map((task) => task.taskId) : [],
      };
    },
  },
  {
    flowId: 'flow:layout-check', label: '格式自检',
    resolveSchedule({ projectContext, categoryTasks, priorFlowTasks }) {
      const cats = categoryTasks.filter((task) => task.flowFlags?.joinLayoutCheck === true);
      const enabled = projectContext.mode === 'normal' && projectContext.layoutCheck && cats.length > 0;
      if (!enabled) return { enabled: false, targetNodeIds: [], dependsOnTaskIds: [] };
      const lastHtmlFlow = [...priorFlowTasks].reverse()
        .find((flow) => ['flow:table-cleanup', 'flow:audit', 'flow:original-coverage'].includes(flow.taskId));
      const deps = new Set(lastHtmlFlow ? [lastHtmlFlow.taskId] : cats.map((task) => task.taskId));
      const businessRender = priorFlowTasks.find((flow) => flow.taskId === 'flow:business-render');
      if (businessRender) deps.add(businessRender.taskId);
      return {
        enabled,
        targetNodeIds: [...new Set(cats.flatMap((task) => task.targetNodeIds))],
        dependsOnTaskIds: [...deps],
      };
    },
  },
  {
    flowId: 'flow:word-convert', label: '逐节转 Word',
    resolveSchedule({ projectContext, categoryTasks, priorFlowTasks }) {
      const cats = categoryTasks.filter((task) => task.outputKind === 'section-markdown');
      const enabled = projectContext.mode === 'normal' && cats.length > 0;
      if (!enabled) return { enabled: false, targetNodeIds: [], dependsOnTaskIds: [] };
      const lastPost = [...priorFlowTasks].reverse()
        .find((flow) => ['flow:layout-check', 'flow:table-cleanup', 'flow:audit', 'flow:original-coverage'].includes(flow.taskId));
      return {
        enabled,
        targetNodeIds: [...new Set(cats.flatMap((task) => task.targetNodeIds))],
        dependsOnTaskIds: lastPost ? [lastPost.taskId] : cats.map((task) => task.taskId),
      };
    },
  },
];

/**
 * 按声明生成 v2 任务图（等价桌面 contentScheduler.buildExecutionPlan 的声明调度部分）。
 * 同分类同产物形态的任务合并为一个任务（同桌面 cat:<mode> 口径）。
 */
export function buildFrameworkPlan(
  leaves: FrameworkLeaf[],
  projectContext: FrameworkProjectContext,
): FrameworkPlanTask[] {
  const grouped = new Map<string, FrameworkPlanTask>();
  for (const leaf of leaves) {
    const decl = resolveCategoryDeclaration(leaf.contentMode);
    if (decl.executorType === 'export-only') continue;
    const key = `${decl.contentMode}\u0000${decl.outputKind}`;
    let task = grouped.get(key);
    if (!task) {
      task = {
        taskId: `cat:${decl.contentMode}`,
        kind: 'category',
        ruleId: decl.contentMode,
        label: decl.label,
        executorType: decl.executorType,
        outputKind: decl.outputKind,
        targetNodeIds: [],
        dependsOnTaskIds: [],
        flowFlags: decl.outputKind === 'section-markdown' ? { ...decl.flowFlags } : {
          needsRestoredDraft: false, joinAudit: false, joinTableCleanup: false, joinLayoutCheck: false,
        },
      };
      grouped.set(key, task);
    }
    task.targetNodeIds.push(leaf.id);
  }
  const categoryTasks = Array.from(grouped.values());
  const flowTasks: FrameworkPlanTask[] = [];
  for (const flow of FRAMEWORK_FIXED_FLOWS) {
    const resolution = flow.resolveSchedule({ projectContext, categoryTasks, priorFlowTasks: flowTasks });
    if (!resolution.enabled) continue;
    const flowTask: FrameworkPlanTask = {
      taskId: flow.flowId,
      kind: 'flow',
      ruleId: flow.flowId,
      label: flow.label,
      executorType: flow.flowId === 'flow:audit' ? 'web-consistency'
        : flow.flowId === 'flow:layout-check' ? 'web-layout'
          : flow.flowId === 'flow:table-cleanup' ? 'web-table-cleanup'
          : flow.flowId === 'flow:restore' ? 'web-restore'
          : flow.flowId === 'flow:original-coverage' ? 'web-original-coverage'
            : 'web-export',
      outputKind: 'none',
      targetNodeIds: resolution.targetNodeIds,
      dependsOnTaskIds: resolution.dependsOnTaskIds,
    };
    flowTasks.push(flowTask);
    const blockedCategoryIds = new Set(resolution.blocksCategoryTaskIds || []);
    for (const categoryTask of categoryTasks) {
      if (!blockedCategoryIds.has(categoryTask.taskId)) continue;
      if (!categoryTask.dependsOnTaskIds.includes(flowTask.taskId)) {
        categoryTask.dependsOnTaskIds.push(flowTask.taskId);
      }
    }
  }
  return sortFrameworkTasks([...categoryTasks, ...flowTasks]);
}

/** 拓扑排序（稳定：同层按原始声明顺序），检测循环依赖。 */
export function sortFrameworkTasks(tasks: FrameworkPlanTask[]): FrameworkPlanTask[] {
  const byId = new Map(tasks.map((task) => [task.taskId, task]));
  const remaining = new Set(tasks.map((task) => task.taskId));
  const result: FrameworkPlanTask[] = [];
  while (remaining.size) {
    const ready = tasks.filter((task) => remaining.has(task.taskId)
      && task.dependsOnTaskIds.every((dep) => !byId.has(dep) || !remaining.has(dep)));
    if (!ready.length) {
      throw new Error(`正文框架任务依赖存在循环：${Array.from(remaining).join(', ')}`);
    }
    for (const task of ready) {
      remaining.delete(task.taskId);
      result.push(task);
    }
  }
  return result;
}

export { BUSINESS_TABLE_CONTENT_MODES };
