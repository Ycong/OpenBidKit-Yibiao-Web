// P1-7 独立节点分类任务 runner（对齐桌面 outlineNodeClassificationTask.cjs）：
// 读取目录中 contentMode=unclassified 的叶子 → 准备招标原文结构 → Agent 输出分类 JSON →
// 程序校验覆盖/唯一性/source 范围 → 原子回写 content_mode、rule_basis 与 format_sources。
import { createTechnicalPlanStore } from '../../technical-plan/store';
import {
  CLASSIFICATION_OUTPUT_FILE,
  FULL_OUTLINE_INPUT_FILE,
  NODE_CLASSIFICATION_JSON_SCHEMA,
  UNCLASSIFIED_NODES_FILE,
  buildClassificationTargets,
  buildOutlineInput,
  buildOutlineSectionHint,
  createClassificationPrompt,
  prepareTenderStructure,
  validateClassificationForAgent,
  type ClassificationOutputItem,
  type TenderStructure,
  type TenderStructureStore,
} from '../../technical-plan/outlineNodeClassification';
import { APPENDIX_SPEC_CONTENT_MODES, OUTLINE_CONTENT_MODE_LABELS } from '../../technical-plan/outlineModes';
import { extractAppendixSpecs } from '../../technical-plan/appendixSpecs';
import { createWorkspacePaths } from '../../document/paths';
import { isAgentBusyResult } from '../../agent/types';
import { getOpenXmlHelperService, type OpenXmlHelperService } from '../../openxml/service';
import type { TaskRunner, TaskRunnerContext } from '../types';
import { createTaskCancelledError, createTaskProgress } from '../utils/taskProgress';

type TechnicalPlanStore = ReturnType<typeof createTechnicalPlanStore>;

export interface OutlineNodeClassificationRunnerDeps {
  store?: Pick<
    TechnicalPlanStore,
    | 'loadTechnicalPlan'
    | 'applyClassifiedOutlineNodes'
    | 'listTenderSourceDocxRelativePaths'
    | 'listTenderSourceFiles'
    | 'readTenderSourceMarkdown'
    | 'readTenderMarkdown'
  >;
  openXmlService?: Pick<OpenXmlHelperService, 'listBlocks'>;
  agentService?: TaskRunnerContext['agentService'];
}

export function createOutlineNodeClassificationRunner(deps: OutlineNodeClassificationRunnerDeps = {}): TaskRunner {
  return async (ctx: TaskRunnerContext) => {
    const progress = createTaskProgress(ctx.updateTask, '开始识别待分类目录节点', 10);
    const isCancelled = () => Boolean(ctx.taskControl.signal?.aborted);
    try {
      const store = deps.store || createTechnicalPlanStore(ctx.prisma);
      const plan = await store.loadTechnicalPlan(ctx.projectId);
      const outline = (plan.outlineData?.outline || []) as unknown as Array<Record<string, unknown>>;
      if (!outline.length) throw new Error('当前没有可分类的目录，请先生成目录');
      const targets = buildClassificationTargets(outline);
      if (!targets.targetNodes.length) {
        await progress.finish('当前目录无待分类节点', { stats: { classification: { classified: 0 } } });
        return;
      }
      const agentService = deps.agentService || ctx.agentService;
      if (!agentService) throw new Error('Agent 服务尚未初始化，无法识别目录分类');
      const outlineGenerationTask = plan.outlineGenerationTask as { stats?: { agent?: { resume_payload?: { outline_mode?: string } } } } | undefined;
      const outlineMode = String(
        outlineGenerationTask?.stats?.agent?.resume_payload?.outline_mode
        || plan.outlineMode
        || 'response-file',
      );
      progress.publish(`开始识别 ${targets.targetNodes.length} 个待分类目录节点`, 15);
      if (isCancelled()) throw createTaskCancelledError();
      progress.publish('正在读取招标原文结构与完整目录上下文', 20);
      const structureStore = store as unknown as TenderStructureStore;
      const structure: TenderStructure = await prepareTenderStructure({
        projectId: ctx.projectId,
        store: structureStore,
        openXmlService: deps.openXmlService || getOpenXmlHelperService(),
        signal: ctx.taskControl.signal,
      });
      if (isCancelled()) throw createTaskCancelledError();
      progress.publish('Agent 正在分析章节用途与招标格式位置', 35);
      const validationInput = {
        targetNodeMap: targets.targetNodeMap,
        existingLeaves: targets.existingLeaves,
        outlineMode,
        structure,
      };
      const result = await agentService.runTask({
        title: '目录待分类节点自动分类',
        prompt: createClassificationPrompt({
          structure,
          outlineMode,
          sectionHint: buildOutlineSectionHint(plan as unknown as Record<string, unknown>),
          existingSpecialCounts: targets.existingSpecialCounts,
        }),
        output_file: CLASSIFICATION_OUTPUT_FILE,
        files: [
          { path: FULL_OUTLINE_INPUT_FILE, content: buildOutlineInput(targets.numberedTree) },
          { path: UNCLASSIFIED_NODES_FILE, content: `${JSON.stringify(targets.targetNodes, null, 2)}\n` },
          ...structure.files,
        ],
        json_validation_schemas: { [CLASSIFICATION_OUTPUT_FILE]: NODE_CLASSIFICATION_JSON_SCHEMA },
        summary_enabled: false,
        max_retries: 1,
        signal: ctx.taskControl.signal,
        project_id: ctx.projectId,
        onActivity: (event: { visible?: boolean; message?: string }) => {
          if (event?.visible !== false && event?.message) progress.publish(String(event.message), 60);
        },
        validateOutput: (candidate) => validateClassificationForAgent(
          candidate?.output_content || candidate?.assistant_text || '',
          validationInput,
        ),
      });
      if (isCancelled()) throw createTaskCancelledError();
      if (isAgentBusyResult(result)) throw new Error(result.message || 'Agent 正在处理其他任务，请稍后重试');
      if (!result?.success) throw new Error((result as { message?: string })?.message || '目录节点分类任务执行失败');
      const validatedResult = result.validation_result as { items?: ClassificationOutputItem[] } | null | undefined;
      const classified = validatedResult?.items
        ? validatedResult as { items: ClassificationOutputItem[] }
        : validateClassificationForAgent(
          result.output_content || result.assistant_text || '',
          validationInput,
        );
      progress.publish('正在写入节点分类结果', 92);
      if (isCancelled()) throw createTaskCancelledError();
      const sourcedAppendixItems = classified.items
        .filter((entry) => APPENDIX_SPEC_CONTENT_MODES.has(String(entry.content_mode || '')) && entry.source)
        .map((entry) => ({
          id: entry.node_id,
          title: targets.targetNodeMap.get(entry.node_id)?.title || '',
          content_mode: entry.content_mode,
          source: entry.source,
        }));
      const appendixSpecsPatch = sourcedAppendixItems.length
        ? extractAppendixSpecs(
            sourcedAppendixItems,
            structure,
            createWorkspacePaths(ctx.projectId).workspaceDir,
          )
        : {};
      const classifiedItems = classified.items as unknown as Array<Record<string, unknown>>;
      const applied = Object.keys(appendixSpecsPatch).length
        ? await store.applyClassifiedOutlineNodes(ctx.projectId, classifiedItems, { appendixSpecsPatch })
        : await store.applyClassifiedOutlineNodes(ctx.projectId, classifiedItems);
      const summaryLines = classified.items.map((entry) => {
        const target = targets.targetNodeMap.get(entry.node_id);
        const label = OUTLINE_CONTENT_MODE_LABELS[entry.content_mode as keyof typeof OUTLINE_CONTENT_MODE_LABELS] || entry.content_mode;
        return `${target?.number || ''} ${target?.title || entry.node_id} → ${label}`.trim();
      });
      const stats = {
        classification: {
          classified: classified.items.length,
          outline_mode: outlineMode,
        },
      };
      await progress.finish(`已完成分类：${summaryLines.join('；')}`, { stats });
      // 任务终态已落库后再带快照广播一次，让已打开的目录页立即刷新节点分类。
      await ctx.updateTask({ status: 'success', progress: 100, stats }, true, {
        outlineData: applied.outlineData,
        technicalPlanPatch: {
          outlineData: applied.outlineData,
          outlineGenerationTask: applied.outlineGenerationTask,
        },
      });
    } catch (error) {
      await progress.flush();
      throw error;
    }
  };
}

export const runOutlineNodeClassificationTask = createOutlineNodeClassificationRunner();
