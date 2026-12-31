// duplicate-analysis（标书查重分析）任务 runner。
//
// P1-1：CPU/FS 密集计算（正文提取/元数据/目录/正文/图片比对）已整体迁入 worker_threads
// （tasks/workers/duplicate-analysis-core.ts + duplicate-analysis.worker.ts），主线程只做：
//   - 任务状态/小节状态写库与 SSE 广播（onSection 串行回写）
//   - 取消：AbortSignal 触发时由 host 立即 worker.terminate()（真取消，释放 worker 内存）
//   - 最终 analysisTask 落库（成功/部分失败）
//
// 跳过逻辑、初始小节形状、状态机语义与原实现保持一致。
import type { TaskRunner, TaskRunnerContext } from '../types';
import { createWorkspacePaths } from '../../document/paths';
import { now, stableFileId, createSignature, getTenderFilesFromPayload, type DuplicateFile } from '../utils/duplicateAnalysisHelpers';
import { runDuplicatePipelineInWorker, type RunDuplicatePipelineInWorkerOptions } from '../workers/duplicate-analysis-host';
import type { DuplicateSectionKey } from '../workers/duplicate-analysis-core';

interface DuplicateCheckWorkspaceStore {
  loadDuplicateCheck(): Promise<Record<string, any>>;
  updateDuplicateCheck(partial: Record<string, any>): Promise<Record<string, any>>;
}

type SectionKey = DuplicateSectionKey;
type Notify = (state: Record<string, any>) => Promise<void>;
type IsCurrent = () => Promise<boolean>;

export interface DuplicateAnalysisRunnerDeps {
  /** 测试注入：默认真实 worker_threads 流水线。 */
  runPipeline?: (options: RunDuplicatePipelineInWorkerOptions) => Promise<'success' | 'error'>;
}

function createInitialAnalysis(signature: string, bidFiles: DuplicateFile[]) {
  const total = bidFiles.length;
  return {
    status: 'running',
    progress: 0,
    message: '正在启动元数据分析',
    signature,
    started_at: now(),
    updated_at: now(),
    contentExtraction: { status: 'running', completed: 0, total: 0 },
    metadataExtraction: { status: total ? 'running' : 'success', completed: 0, total },
    files: [] as Record<string, unknown>[],
    rows: [] as Record<string, unknown>[],
    contentFiles: [] as Record<string, unknown>[],
    logs: [] as string[],
  };
}

function createInitialOutlineAnalysis(signature: string, bidFiles: DuplicateFile[]) {
  return {
    status: 'pending',
    progress: 0,
    message: '等待元数据提取完成后开始目录分析',
    signature,
    started_at: now(),
    updated_at: now(),
    tenderSentenceCount: 0,
    tenderMatchedItemCount: 0,
    extraction: { status: bidFiles.length ? 'pending' : 'success', completed: 0, total: bidFiles.length },
    files: [] as Record<string, unknown>[],
    duplicateGroups: [] as Record<string, unknown>[],
    pairwiseSimilarities: [] as Record<string, unknown>[],
  };
}

function createInitialContentAnalysis(signature: string, bidFiles: DuplicateFile[]) {
  return {
    status: 'pending',
    progress: 0,
    message: '等待正文内容提取完成后开始正文比对',
    signature,
    started_at: now(),
    updated_at: now(),
    tenderSentenceCount: 0,
    tenderMatchedSentenceCount: 0,
    totalSentenceCount: 0,
    extraction: { status: bidFiles.length ? 'pending' : 'success', completed: 0, total: bidFiles.length },
    duplicateSentences: [] as Record<string, unknown>[],
  };
}

function createInitialImageAnalysis(signature: string, bidFiles: DuplicateFile[]) {
  return {
    status: 'pending',
    progress: 0,
    message: '等待正文内容提取完成后开始图片比对',
    signature,
    started_at: now(),
    updated_at: now(),
    extraction: { status: bidFiles.length ? 'pending' : 'success', completed: 0, total: bidFiles.length },
    totalImageCount: 0,
    files: [] as Record<string, unknown>[],
    duplicateImages: [] as Record<string, unknown>[],
  };
}

function analysisProgress(value: { status?: string; progress?: number } | undefined): number {
  if (!value) return 0;
  if (value.status === 'success' || value.status === 'error') return 100;
  return Math.max(0, Math.min(Number(value.progress) || 0, 99));
}

function overallProgress(state: Record<string, any> | undefined | null): number {
  if (!state) return 0;
  const values = [analysisProgress(state.metadataAnalysis), analysisProgress(state.outlineAnalysis), analysisProgress(state.contentAnalysis), analysisProgress(state.imageAnalysis)];
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function latestAnalysisMessage(state: Record<string, any> | undefined | null): string {
  if (!state) return '标书查重分析运行中。';
  return state.imageAnalysis?.message || state.contentAnalysis?.message || state.outlineAnalysis?.message || state.metadataAnalysis?.message || '标书查重分析运行中。';
}

// 写某个分析小节到 store 并广播整域快照（与桌面 updateAnalysis 四胞胎同语义）。
async function updateAnalysisSection(
  workspaceStore: DuplicateCheckWorkspaceStore,
  sectionKey: SectionKey,
  partial: Record<string, unknown>,
  notify: Notify,
  isCurrent: IsCurrent,
): Promise<Record<string, any> | null> {
  if (!(await isCurrent())) return null;
  const prev = (await workspaceStore.loadDuplicateCheck()) || {};
  const prevAnalysis = prev[sectionKey] || {};
  const nextSection = { ...prevAnalysis, ...partial, updated_at: now() };
  const next = await workspaceStore.updateDuplicateCheck({ [sectionKey]: nextSection });
  await notify(next);
  return next;
}

export function createDuplicateAnalysisRunner(deps: DuplicateAnalysisRunnerDeps = {}): TaskRunner {
  return async (ctx: TaskRunnerContext) => {
    const workspaceStore = ctx.workspaceStore as unknown as DuplicateCheckWorkspaceStore;
    const { updateTask, projectId } = ctx;
    const payload = ctx.payload || {};
    const paths = createWorkspacePaths(projectId);

    const signature = createSignature(payload);
    const force = payload.force === true;
    const bidFiles = (Array.isArray(payload.bidFiles) ? payload.bidFiles : []) as DuplicateFile[];
    const tenderFiles = getTenderFilesFromPayload(payload) as DuplicateFile[];

    const isCurrent = async (): Promise<boolean> => {
      if (!signature) return true;
      const current = (await workspaceStore.loadDuplicateCheck()) || {};
      const currentSignature = createSignature({ tenderFile: current.tenderFile || null, tenderFiles: Array.isArray(current.tenderFiles) ? current.tenderFiles : [], bidFiles: Array.isArray(current.bidFiles) ? current.bidFiles : [] });
      return currentSignature === signature;
    };

    // 跳过：4 个小节均已 success 且签名一致（非 force 重跑）。
    const current = (await workspaceStore.loadDuplicateCheck()) || {};
    if (!force
      && current.metadataAnalysis?.signature === signature && current.metadataAnalysis?.status === 'success'
      && current.outlineAnalysis?.signature === signature && current.outlineAnalysis?.status === 'success'
      && current.contentAnalysis?.signature === signature && current.contentAnalysis?.status === 'success'
      && current.imageAnalysis?.signature === signature && current.imageAnalysis?.status === 'success') {
      const skippedTask = await updateTask({ status: 'success', progress: 100, logs: ['标书查重分析已完成，无需重复分析。'] });
      const nextState = await workspaceStore.updateDuplicateCheck({ analysisTask: skippedTask });
      await updateTask({ status: 'success', progress: 100, logs: ['标书查重分析已完成，无需重复分析。'] }, nextState as unknown as boolean);
      return;
    }

    const metadataAnalysis = createInitialAnalysis(signature, bidFiles);
    const outlineAnalysis = createInitialOutlineAnalysis(signature, bidFiles);
    const contentAnalysis = createInitialContentAnalysis(signature, bidFiles);
    const imageAnalysis = createInitialImageAnalysis(signature, bidFiles);
    const initialLogs = [force ? '开始重新执行标书查重分析。' : '开始执行标书查重分析。'];
    let latestLog = initialLogs[0];

    const initialTask = await updateTask({ status: 'running', progress: 0, logs: initialLogs });
    const initialState = await workspaceStore.updateDuplicateCheck({
      tenderFile: tenderFiles[0] || null,
      tenderFiles,
      bidFiles,
      metadataAnalysis,
      outlineAnalysis,
      contentAnalysis,
      imageAnalysis,
      analysisTask: initialTask,
    });
    await updateTask({ status: 'running', progress: 0, logs: initialLogs }, initialState as unknown as boolean);

    const notify = async (nextState: Record<string, any>): Promise<void> => {
      const message = latestAnalysisMessage(nextState);
      const partial: Record<string, unknown> = { status: 'running', progress: overallProgress(nextState) };
      if (message && message !== latestLog) {
        latestLog = message;
        partial.logs = [message];
      }
      await updateTask(partial as Parameters<typeof updateTask>[0], nextState as unknown as boolean);
    };

    const runPipeline = deps.runPipeline || runDuplicatePipelineInWorker;
    let finalStatus: 'success' | 'error';
    try {
      finalStatus = await runPipeline({
        input: {
          workspaceDir: paths.workspaceDir,
          contentDir: paths.duplicateCheckContentDir,
          tenderFiles,
          bidFiles,
        },
        signal: ctx.taskControl.signal,
        onSection: async (section, partial) => {
          await updateAnalysisSection(workspaceStore, section, partial, notify, isCurrent);
        },
      });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : String(error || '标书查重分析失败');
      if (await isCurrent()) {
        const currentState = (await workspaceStore.loadDuplicateCheck()) || {};
        const patch: Record<string, unknown> = {};
        for (const sectionKey of ['metadataAnalysis', 'outlineAnalysis', 'contentAnalysis', 'imageAnalysis'] as const) {
          const section = currentState[sectionKey] as Record<string, unknown> | undefined;
          if (section && section.status !== 'success' && section.status !== 'error') {
            const failedSection: Record<string, unknown> = {
              ...section,
              status: 'error',
              progress: analysisProgress(section),
              message,
              updated_at: now(),
            };
            for (const nestedKey of ['contentExtraction', 'metadataExtraction'] as const) {
              const nested = section[nestedKey] as Record<string, unknown> | undefined;
              if (nested && nested.status !== 'success' && nested.status !== 'error') {
                failedSection[nestedKey] = { ...nested, status: 'error' };
              }
            }
            patch[sectionKey] = failedSection;
          }
        }
        if (Object.keys(patch).length) {
          const nextState = await workspaceStore.updateDuplicateCheck(patch);
          await updateTask({ status: 'running', logs: [message] }, nextState as unknown as boolean);
        }
      }
      throw error;
    }

    const doneLog = finalStatus === 'success' ? '标书查重分析完成。' : '标书查重分析完成，部分结果失败。';
    const finalTask = await updateTask({ status: finalStatus, progress: 100, logs: [doneLog] });
    if (!(await isCurrent())) return;
    const finalState = await workspaceStore.updateDuplicateCheck({ analysisTask: finalTask });
    await updateTask({ status: finalStatus, progress: 100, logs: [doneLog] }, finalState as unknown as boolean);
  };
}

export const runDuplicateAnalysisTask = createDuplicateAnalysisRunner();
