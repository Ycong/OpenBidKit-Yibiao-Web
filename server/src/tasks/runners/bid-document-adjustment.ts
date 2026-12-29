// L4 runner: bid-document-adjustment（正文阶段 AI 调整 / 导出修复）。
// 移植自桌面 client/electron/services/bidDocumentAdjustmentTask.cjs。
//
// Web 适配差异：
//  - 桌面 Agent 直接改本地 SQLite 与 正文/<id>.html；Web 正式数据在 PG 且按项目隔离，
//    Agent 只改任务工作区里的 项目目录.json / 正文/<id>.md，校验后由本 runner 调用
//    workspaceStore.updateTechnicalPlan 回写目录、章节状态、字数与修订号。
//  - 无桌宠持久会话：每次调整为独立 Agent 任务（文件每次按最新正式数据重写），
//    同一 task 内校验失败由 Agent runtime 的 max_retries 自动修复；暂停后「继续」按上次要求重新发起。
//  - 导出修复：origin=export 时任务结束后按原导出配置重新整本导出验收；验收失败会捕获新的
//    失败现场并再发起一轮（最多 2 轮）。
import type { TaskRunner } from '../types';
import { isAgentBusyResult } from '../../agent/types';
import {
  ADJUSTMENT_REQUIREMENT_FILE,
  ADJUSTMENT_RESULT_FILE,
  buildAdjustmentContext,
  buildAdjustmentFiles,
  buildAdjustmentPrompt,
  buildSectionRequirement,
  readAdjustmentWorkspace,
  syncAdjustmentToPlan,
  type DocumentAdjustmentContext,
} from '../../technical-plan/documentAdjustment';
import { readExportFailure, buildExportRepairRequirement, captureExportFailure } from '../../technical-plan/exportFailure';
import { createWorkspacePaths } from '../../document/paths';
import { exportWordToBuffer } from '../../export/service';
import { exportWordWithOpenXml, shouldUseOpenXmlExport } from '../../export/openxmlExport';
import { getOpenXmlHelperService } from '../../openxml/service';

interface AdjustmentWorkspaceStore {
  loadTechnicalPlan(): Promise<Record<string, any>>;
  updateTechnicalPlan(partial: Record<string, unknown>): Promise<Record<string, any>>;
  readTenderMarkdown?(): Promise<string>;
}

const ADJUSTMENT_TIMEOUT_MS = 60 * 60 * 1000;
const PAUSE_POLL_MS = 500;

function pauseError(): Error {
  const error = new Error('任务已暂停') as Error & { code?: string };
  error.code = 'CONTENT_GENERATION_PAUSED';
  return error;
}

export const runBidDocumentAdjustmentTask: TaskRunner = async (ctx) => {
  const store = ctx.workspaceStore as unknown as AdjustmentWorkspaceStore;
  const agentService = ctx.agentService as any;
  const { payload, updateTask, taskControl } = ctx;
  const resume = Boolean(payload.resume);
  let plan = await store.loadTechnicalPlan();
  // 恢复时引擎已把新任务写入任务字段；上一次的要求/来源在 previousState（启动前快照）或旧统计数据中。
  const previousTask = (ctx.previousState as Record<string, any> | undefined)?.bidDocumentAdjustmentTask
    || plan.bidDocumentAdjustmentTask;
  const previousAdjustment = previousTask?.stats?.adjustment as Record<string, any> | undefined;
  const origin = payload.origin === 'export' || payload.origin === 'export-repair'
    || (!payload.origin && resume && previousAdjustment?.origin === 'export') ? 'export' : 'adjust';
  if (!plan.outlineData?.outline?.length) throw new Error('当前没有可调整的投标文件');
  if (plan.documentAdjustmentEnabled !== true) throw new Error('请先确认启用 AI 调整');
  let failureId = String(payload.failureId || payload.failure_id || (resume ? previousAdjustment?.failure_id : '') || '');
  const sectionIds: string[] = (Array.isArray(payload.sectionIds)
    ? payload.sectionIds
    : Array.isArray(payload.section_ids)
      ? payload.section_ids
      : resume && Array.isArray(previousAdjustment?.section_ids)
        ? previousAdjustment!.section_ids
        : []
  ).map((id: unknown) => String(id || '')).filter(Boolean);
  let requirement = String(payload.requirement || (resume ? previousAdjustment?.requirement : '') || '');
  let logs = [origin === 'export' ? '正在准备导出问题 AI 修复' : '正在准备投标文件 AI 调整'];
  const started_at = new Date().toISOString();
  let phase = 'preparing';
  let changedNodeIds = new Set<string>();
  let rulePageRecompile = false;
  let revision: string | undefined;
  let exported: { warnings?: string[] } | undefined;
  let summary = '';
  let stats: Record<string, any> = {
    adjustment: {
      origin, requirement, section_ids: sectionIds, failure_id: failureId,
      phase, started_at,
    },
  };

  const patchStats = (partial: Record<string, unknown>) => {
    stats = { ...stats, adjustment: { ...stats.adjustment, ...partial } };
  };
  const setPhase = async (value: string, message: string) => {
    phase = value;
    logs = [...logs, message];
    patchStats({ phase: value });
    await updateTask({ status: 'running', progress: 10, logs, stats }, true);
  };

  try {
    if (!agentService?.runTask) throw new Error('Agent 服务不可用，无法执行 AI 调整');
    let context: DocumentAdjustmentContext = buildAdjustmentContext(plan as any);
    let failure = origin === 'export' ? readExportFailure(ctx.projectId, failureId) : null;
    if (origin === 'export' && !failure) throw new Error('未找到导出失败现场，请重新导出后再尝试 AI 修复');
    if (origin === 'export') {
      requirement = buildExportRepairRequirement(failure!);
    } else if (sectionIds.length) {
      requirement = buildSectionRequirement(context, sectionIds, requirement);
    }
    if (!String(requirement || '').trim()) throw new Error('请输入调整要求');
    patchStats({ requirement, failure_id: failureId });
    await updateTask({ status: 'running', progress: 5, logs, stats }, true);
    await setPhase('adjusting', origin === 'export' ? '正在修复导出问题' : '正在调整投标文件');

    const tenderMarkdown = store.readTenderMarkdown ? await store.readTenderMarkdown().catch(() => '') : '';
    const maxAttempts = origin === 'export' ? 2 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (taskControl.isPauseRequested()) throw pauseError();
      context = buildAdjustmentContext(plan as any);
      const files = buildAdjustmentFiles(context, { tenderMarkdown });
      files.push({ path: ADJUSTMENT_REQUIREMENT_FILE, content: requirement });
      const prompt = buildAdjustmentPrompt(context, { kind: origin === 'export' ? 'export' : 'adjust', requirement });

      const controller = new AbortController();
      const poll = setInterval(() => {
        if (taskControl.isPauseRequested() && !controller.signal.aborted) controller.abort(pauseError());
      }, PAUSE_POLL_MS);
      let result: any;
      try {
        result = await agentService.runTask({
          task_id: `${(ctx as any).diagnosticTraceId || Date.now()}-adjust-${attempt}`,
          title: origin === 'export' ? '投标文件导出修复' : '投标文件 AI 调整',
          prompt,
          output_file: ADJUSTMENT_RESULT_FILE,
          files,
          timeout_ms: ADJUSTMENT_TIMEOUT_MS,
          max_retries: 1,
          signal: controller.signal,
          project_id: ctx.projectId,
          onActivity: (event: { visible?: boolean; message?: string }) => {
            if (event?.visible !== false && event?.message) {
              logs = [...logs, String(event.message)];
              void updateTask({ status: 'running', logs }, true).catch(() => undefined);
            }
          },
          validateOutput: (_candidate: unknown, validationContext: { workspace_dir?: string }) => {
            if (!validationContext?.workspace_dir) throw new Error('Agent 工作区缺失，无法校验调整结果');
            const parsed = readAdjustmentWorkspace(validationContext.workspace_dir, context);
            if (parsed.errors.length) throw new Error(parsed.errors.join('\n'));
            if (!parsed.changedOutline && parsed.changedContentIds.length === 0) {
              throw new Error('未检测到任何目录或正文修改；如无需修改请说明原因，否则请把修改写入 项目目录.json 或 正文/<节点ID>.md');
            }
            return { value: { changed_outline: parsed.changedOutline, changed_content_ids: parsed.changedContentIds } };
          },
        });
      } finally {
        clearInterval(poll);
      }
      if (taskControl.isPauseRequested() || controller.signal.aborted) throw pauseError();
      if (isAgentBusyResult(result)) throw new Error(result.message || 'Agent 正在处理其他任务，请稍后重试');
      if (!result?.success) throw new Error(result?.message || 'AI 调整任务执行失败');

      // 以存档工作区为准重新读取并回写正式状态（Agent 可能被 runtime 自动修复重试过）。
      await setPhase('refreshing', '正在保存调整结果并刷新正式内容');
      const parsed = readAdjustmentWorkspace(result.workspace_dir, context);
      if (parsed.errors.length) throw new Error(parsed.errors.join('\n'));
      if (!parsed.changedOutline && parsed.changedContentIds.length === 0) {
        throw new Error('未检测到任何目录或正文修改');
      }
      const sync = syncAdjustmentToPlan(plan as any, parsed);
      changedNodeIds = new Set([...Array.from(changedNodeIds), ...sync.changedNodeIds]);
      rulePageRecompile = rulePageRecompile || sync.rulePageRecompile;
      revision = String(sync.contentGenerationRuntime.content_revision || revision || '');
      plan = await store.updateTechnicalPlan({
        outlineData: sync.outlineData,
        contentGenerationSections: sync.contentGenerationSections,
        contentGenerationRuntime: sync.contentGenerationRuntime,
        ...(sync.contentGenerationTask ? { contentGenerationTask: sync.contentGenerationTask } : {}),
      });
      summary = String(result.assistant_text || result.output_content || '').trim();
      if (origin !== 'export') break;

      await setPhase('verifying', '正在按原导出配置重新整本导出验收');
      const snapshot = failure?.snapshot || {};
      const workspaceDir = createWorkspacePaths(ctx.projectId).workspaceDir;
      const project = await ctx.prisma.project.findUnique({
        where: { id: ctx.projectId },
        select: { projectCode: true, name: true },
      });
      const exportPayload = {
        project_code: project?.projectCode || undefined,
        project_name: project?.name || snapshot.project_name || undefined,
        outline: (plan.outlineData?.outline || []) as any[],
        export_format: (snapshot.export_format as Record<string, unknown> | null) || null,
        base_dir: workspaceDir,
      };
      try {
        const openXml = getOpenXmlHelperService();
        const useOpenXml = openXml.isAvailable()
          && shouldUseOpenXmlExport(ctx.projectId, String(plan.outlineMode || 'aligned'), true);
        const resultExport = useOpenXml
          ? await exportWordWithOpenXml({ ...exportPayload, projectId: ctx.projectId }, { prisma: ctx.prisma, projectId: ctx.projectId })
          : await exportWordToBuffer(exportPayload as any, {});
        exported = { warnings: resultExport.warnings };
        break;
      } catch (exportError: any) {
        if (agentService && attempt + 1 < maxAttempts) {
          failureId = captureExportFailure(ctx.projectId, {
            project_name: exportPayload.project_name,
            export_format: exportPayload.export_format,
            workspaceDir,
          }, exportError, { phase: String(exportError?.phase || 'convert') }) || failureId;
          failure = readExportFailure(ctx.projectId, failureId);
          if (!failure) throw exportError;
          requirement = buildExportRepairRequirement(failure);
          patchStats({ failure_id: failureId });
          logs = [...logs, '整本导出验收未通过，正在把新的失败现场交给 Agent 继续修复'];
          await updateTask({ status: 'running', progress: 20, logs, stats }, true);
          continue;
        }
        throw exportError;
      }
    }

    await setPhase('completed', '正在完成调整');
    logs = [...logs, '投标文件 AI 调整完成'];
    patchStats({
      phase: 'completed',
      summary: summary || '投标文件已按要求调整。',
      failure_id: failureId || undefined,
      changed_node_ids: [...changedNodeIds],
      content_revision: revision,
      rule_page_recompile: rulePageRecompile,
      ...(exported ? { export_verified: true, warnings: exported.warnings || [] } : {}),
    });
    await updateTask({ status: 'success', progress: 100, logs, stats }, true);
  } catch (error: any) {
    if (taskControl.isPauseRequested() || error?.code === 'CONTENT_GENERATION_PAUSED') {
      logs = [...logs, 'AI 调整已暂停，可稍后重新发起'];
      patchStats({ phase: 'paused' });
      await updateTask({ status: 'paused', logs, stats, pause_requested: false }, true);
      return;
    }
    const message = error?.message || String(error);
    logs = [...logs, message];
    patchStats({ phase: 'error', error: message });
    await updateTask({ status: 'error', error: message, logs, stats }, true);
  }
};
