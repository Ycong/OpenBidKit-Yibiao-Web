import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  ImageAttachmentPicker,
  MarkdownEditor,
  MarkdownFullscreenViewer,
  MarkdownRenderer,
  isLibreOfficeRequiredMessage,
  useDocumentParseNotice,
  useToast,
} from '../../../shared/ui';
import {
  releaseImageAttachments,
  uploadImageAttachmentDrafts,
  type ImageAttachmentDraft,
} from '../../../shared/ai/imageAttachments';
import type { OutlineItem } from '../../../shared/types';
import type { OriginalPlanRestorationResult } from '../../../shared/api/technical-plan';
import type {
  BackgroundTaskState,
  TechnicalPlanState,
  TechnicalPlanStep,
  TechnicalPlanWorkflowKind,
} from '../types';
import { useConfirmAction } from '../hooks/useConfirmAction';
import {
  buildExpansionWorkspaceModel,
  findExpansionOutlineItem,
  formatRestorationRate,
  getExpansionPhaseLabel,
  getExpansionTaskStatusLabel,
  normalizeOutlineExpansionMode,
  type ExpansionOutlineRow,
} from '../utils/expansionWorkspace';

type ExpansionAction = 'upload' | 'outline' | 'content' | 'pause' | 'resume' | 'chapter' | 'save' | null;
type OutlineExpansionModeValue = 'original-only' | 'ai-complement';

interface ExistingPlanExpandPageProps {
  workflowKind: TechnicalPlanWorkflowKind;
  state: TechnicalPlanState;
  bidAnalysisReady: boolean;
  globalFactsReady: boolean;
  exporting: boolean;
  onOriginalPlanImported: (state: TechnicalPlanState, markdown: string) => void;
  onStateMerged: (partial: Partial<TechnicalPlanState>) => void;
  onContentSaved: (item: OutlineItem, content: string) => Promise<void> | void;
  onGoToStep: (step: TechnicalPlanStep) => void;
  onExport: () => void;
  onSwitchWorkflow?: () => void;
}

function isTaskState(value: unknown): value is BackgroundTaskState {
  return Boolean(value && typeof value === 'object' && 'task_id' in (value as Record<string, unknown>));
}

function ExistingPlanExpandPage({
  workflowKind,
  state,
  bidAnalysisReady,
  globalFactsReady,
  exporting,
  onOriginalPlanImported,
  onStateMerged,
  onContentSaved,
  onGoToStep,
  onExport,
  onSwitchWorkflow,
}: ExistingPlanExpandPageProps) {
  const { showToast } = useToast();
  const { showDocumentParseNotice } = useDocumentParseNotice();
  const { confirmAsync, dialogElement: confirmDialog } = useConfirmAction();
  const isExpansionWorkflow = workflowKind === 'existing-plan-expansion';

  const [originalMarkdown, setOriginalMarkdown] = useState('');
  const [originalMarkdownLoading, setOriginalMarkdownLoading] = useState(false);
  const [restorationStats, setRestorationStats] = useState<OriginalPlanRestorationResult | null>(null);
  const [leftTab, setLeftTab] = useState<'outline' | 'original'>('outline');
  const [outlineExpansionMode, setOutlineExpansionMode] = useState<OutlineExpansionModeValue>(
    normalizeOutlineExpansionMode(state.outlineExpansionMode),
  );
  const [selectedItemId, setSelectedItemId] = useState('');
  const [editing, setEditing] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [requirementItem, setRequirementItem] = useState<ExpansionOutlineRow | null>(null);
  const [requirement, setRequirement] = useState('');
  const [fullAttachments, setFullAttachments] = useState<ImageAttachmentDraft[]>([]);
  const [chapterAttachments, setChapterAttachments] = useState<ImageAttachmentDraft[]>([]);
  const [multimodalEnabled, setMultimodalEnabled] = useState(true);
  const [actionBusy, setActionBusy] = useState<ExpansionAction>(null);

  const model = useMemo(() => buildExpansionWorkspaceModel({
    outline: state.outlineData?.outline || [],
    sections: state.contentGenerationSections,
    plans: state.contentGenerationPlans,
  }), [state.outlineData, state.contentGenerationSections, state.contentGenerationPlans]);

  const outlineTask = state.outlineGenerationTask;
  const contentTask = state.contentGenerationTask;
  const contentRunning = contentTask?.status === 'running';
  const contentPausing = contentTask?.status === 'pausing' || actionBusy === 'pause';
  const contentPaused = contentTask?.status === 'paused';
  const contentFailed = contentTask?.status === 'error';
  const outlineInFlight = outlineTask?.status === 'running' || outlineTask?.status === 'pausing';
  const contentBlocked = contentRunning || contentTask?.status === 'pausing' || contentPaused || outlineInFlight;
  const hasOutline = Boolean(state.outlineData?.outline?.length);
  const allLeavesHaveContent = model.leafCount > 0 && model.completedCount === model.leafCount;
  const originalPlanFile = state.originalPlanFile;

  const displayedTask = outlineInFlight ? outlineTask : (contentTask || outlineTask);
  const displayedTaskKind: 'content' | 'outline' | null = displayedTask
    ? (displayedTask === outlineTask && outlineInFlight ? 'outline' : (displayedTask === contentTask ? 'content' : 'outline'))
    : null;
  const displayedTaskLogs = Array.isArray(displayedTask?.logs) ? displayedTask.logs : [];
  const displayedTaskProgress = Math.min(100, Math.max(0, Math.round(Number(displayedTask?.progress || 0))));
  const contentStats = contentTask?.stats?.content;
  const liveRestoration = contentStats?.original_restoration;
  const restoration = liveRestoration || restorationStats;
  const rateLabel = formatRestorationRate(restoration?.rate ?? null);

  const selectedLeaf = model.leaves.find((row) => row.id === selectedItemId) || null;
  const selectedItem = selectedLeaf ? findExpansionOutlineItem(state.outlineData?.outline || [], selectedItemId) : null;
  const selectedContent = selectedLeaf?.content || '';

  useEffect(() => {
    window.yibiao?.config.load()
      .then((config) => setMultimodalEnabled(Boolean(config.multimodal_enabled)))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (requirementItem) {
      window.yibiao?.config.load()
        .then((config) => setMultimodalEnabled(Boolean(config.multimodal_enabled)))
        .catch(() => undefined);
    } else {
      setChapterAttachments([]);
    }
  }, [requirementItem]);

  useEffect(() => {
    if (!isExpansionWorkflow || !originalPlanFile) {
      setOriginalMarkdown('');
      return;
    }
    let alive = true;
    setOriginalMarkdownLoading(true);
    window.yibiao?.technicalPlan.readOriginalPlanMarkdown()
      .then((markdown) => {
        if (alive) setOriginalMarkdown(markdown || '');
      })
      .catch((error) => {
        if (alive) showToast(error instanceof Error ? error.message : '读取原方案 Markdown 失败', 'error');
      })
      .finally(() => {
        if (alive) setOriginalMarkdownLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [isExpansionWorkflow, originalPlanFile?.contentHash, originalPlanFile?.markdownPath, showToast]);

  useEffect(() => {
    if (!isExpansionWorkflow || !originalPlanFile) {
      setRestorationStats(null);
      return;
    }
    if (!window.yibiao?.technicalPlan.getOriginalPlanRestoration) return;
    let alive = true;
    window.yibiao.technicalPlan.getOriginalPlanRestoration()
      .then((result) => {
        if (alive) setRestorationStats(result);
      })
      .catch(() => {
        if (alive) setRestorationStats(null);
      });
    return () => {
      alive = false;
    };
  }, [isExpansionWorkflow, originalPlanFile?.contentHash, originalPlanFile?.markdownPath, contentTask?.status]);

  useEffect(() => {
    setOutlineExpansionMode(normalizeOutlineExpansionMode(state.outlineExpansionMode));
  }, [state.outlineExpansionMode]);

  useEffect(() => {
    if (!model.leaves.length) {
      setSelectedItemId('');
      return;
    }
    if (!selectedItemId || !model.leaves.some((row) => row.id === selectedItemId)) {
      setSelectedItemId(model.leaves[0].id);
    }
  }, [model.leaves, selectedItemId]);

  useEffect(() => {
    setEditing(false);
    setIsPreviewing(false);
    setDraftContent('');
  }, [selectedItemId]);

  const importOriginalPlan = async () => {
    if (!isExpansionWorkflow) return;
    if (contentBlocked) {
      showToast('当前有任务正在运行或已暂停，请先完成任务后再替换原方案', 'info');
      return;
    }
    if (actionBusy) return;

    if (hasOutline) {
      const ok = await confirmAsync({
        title: '重新导入原方案将清空扩写进度',
        description: '重新导入会清除已生成的目录、全局事实与正文，并保留在当前扩写步骤。此操作不可撤销，是否继续？',
        confirmText: '确认重新导入',
      });
      if (!ok) return;
    }

    setActionBusy('upload');
    try {
      const result = await window.yibiao?.technicalPlan.importOriginalPlanDocument();
      if (!result?.success) {
        const message = result?.message || '未导入文件';
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' ? 'info' : 'error');
        return;
      }
      if (!result.state || !result.markdown) {
        showToast('原方案解析结果为空', 'error');
        return;
      }

      let nextState: TechnicalPlanState = result.state;
      try {
        const persisted = await window.yibiao?.technicalPlan.updateStep('expand');
        if (persisted) nextState = persisted;
      } catch {
        // 当前页保持 STEP 06；即使步骤持久化失败，也先用导入结果刷新页面。
      }
      const next = { ...nextState, step: 'expand' as const };
      setOriginalMarkdown(result.markdown);
      setSelectedItemId('');
      setLeftTab('original');
      onOriginalPlanImported(next, result.markdown);
      showToast(result.message || '原方案已导入', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '原方案解析失败';
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const generateOutline = async () => {
    if (!state.originalPlanFile) {
      showToast('请先上传原方案', 'info');
      return;
    }
    if (!bidAnalysisReady) {
      showToast('请先完成 STEP 02 招标文件解析', 'info');
      return;
    }
    if (contentBlocked || actionBusy) {
      showToast('当前有任务正在运行或已暂停，请稍后再试', 'info');
      return;
    }
    if (hasOutline || Object.values(state.contentGenerationSections || {}).some((section) => String(section.content || '').trim())) {
      const ok = await confirmAsync({
        title: '重新生成目录将清空现有正文',
        description: '重新提取并生成目录会清除已生成的正文与章节计划，原方案文件和招标解析结果会保留。是否继续？',
        confirmText: '确认重新生成',
      });
      if (!ok) return;
    }

    setActionBusy('outline');
    try {
      const result = await window.yibiao?.tasks.startOutlineGeneration({
        outline_expansion_mode: outlineExpansionMode,
        outline_mode: state.outlineMode,
        reference_knowledge_document_ids: state.referenceKnowledgeDocumentIds,
        mirror_procurement: state.mirrorProcurementEnabled !== false,
      });
      if (isTaskState(result)) onStateMerged({ outlineGenerationTask: result });
      onStateMerged({ outlineExpansionMode });
      showToast(outlineExpansionMode === 'original-only'
        ? '原方案目录提取任务已在后台启动'
        : '基于原方案补充目录的任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动目录生成任务失败', 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const startContentTask = async (
    payload: Record<string, unknown>,
    busy: 'content' | 'chapter',
    successMessage: string,
    drafts: ImageAttachmentDraft[] = [],
  ): Promise<boolean> => {
    setActionBusy(busy);
    let uploadedAttachmentIds: string[] = [];
    try {
      uploadedAttachmentIds = await uploadImageAttachmentDrafts(drafts);
      const result = await window.yibiao?.tasks.startContentGeneration({
        ...payload,
        ...(uploadedAttachmentIds.length ? { imageAttachmentIds: uploadedAttachmentIds } : {}),
      });
      if (isTaskState(result)) onStateMerged({ contentGenerationTask: result });
      setEditing(false);
      setIsPreviewing(false);
      setDraftContent('');
      showToast(successMessage, 'success');
      return true;
    } catch (error) {
      await releaseImageAttachments(uploadedAttachmentIds);
      showToast(error instanceof Error ? error.message : '启动扩写任务失败', 'error');
      return false;
    } finally {
      setActionBusy(null);
    }
  };

  const startFullContent = async (regenerate: boolean) => {
    if (!state.outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }
    if (!globalFactsReady) {
      showToast('请先完成 STEP 04 全局事实设定', 'info');
      return;
    }
    if (contentBlocked || actionBusy) return;
    if (regenerate) {
      const ok = await confirmAsync({
        title: '重新扩写全文',
        description: '将清空当前显示的全部正文，再按目录重新还原原方案并扩写；原方案、目录与全局事实不会删除。是否继续？',
        confirmText: '确认重新扩写',
      });
      if (!ok) return;
    }
    const started = await startContentTask({
      regenerate,
      generationOptions: state.contentGenerationOptions,
    }, 'content', regenerate ? '正文重新扩写任务已在后台启动' : '原方案还原与扩写任务已在后台启动', fullAttachments);
    if (started) setFullAttachments([]);
  };

  const pauseGeneration = async () => {
    if (!contentRunning || actionBusy) return;
    setActionBusy('pause');
    try {
      const result = await window.yibiao?.tasks.pauseContentGeneration();
      if (isTaskState(result)) onStateMerged({ contentGenerationTask: result });
      showToast('正在暂停正文生成，当前 AI 请求完成后会停止调度新任务', 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '暂停正文生成失败', 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const resumeGeneration = async () => {
    if (!contentPaused || actionBusy) return;
    setActionBusy('resume');
    try {
      const result = await window.yibiao?.tasks.startContentGeneration({ resume: true });
      if (isTaskState(result)) onStateMerged({ contentGenerationTask: result });
      showToast('已继续原方案还原与扩写任务', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '继续扩写失败', 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handlePrimaryAction = () => {
    if (contentRunning) {
      void pauseGeneration();
      return;
    }
    if (contentPaused) {
      void resumeGeneration();
      return;
    }
    if (contentPausing || outlineInFlight || actionBusy) return;
    if (!state.originalPlanFile) {
      showToast('请先上传原方案', 'info');
      return;
    }
    if (!hasOutline) {
      showToast('请先在左侧生成目录', 'info');
      return;
    }
    if (!globalFactsReady) {
      showToast('请先完成 STEP 04 全局事实设定', 'info');
      return;
    }
    if (contentFailed) {
      void startFullContent(false);
      return;
    }
    if (allLeavesHaveContent) {
      void startFullContent(true);
      return;
    }
    void startFullContent(false);
  };

  const openChapterRequirement = (row: ExpansionOutlineRow | null) => {
    if (!row) return;
    if (contentBlocked) {
      showToast('请先完成当前任务或继续已暂停的任务，再扩写章节', 'info');
      return;
    }
    if (actionBusy) return;
    setRequirementItem(row);
    setRequirement('');
  };

  const startChapterExpansion = async () => {
    const row = requirementItem;
    if (!row) return;
    if (contentBlocked || actionBusy) return;
    const started = await startContentTask({
      regenerate: true,
      targetItemId: row.id,
      requirement: requirement.trim(),
      generationOptions: state.contentGenerationOptions,
    }, 'chapter', '本章扩写任务已在后台启动', chapterAttachments);
    if (started) {
      setSelectedItemId(row.id);
      setRequirementItem(null);
      setRequirement('');
      setChapterAttachments([]);
    }
  };

  const startEditing = () => {
    if (!selectedLeaf || !selectedItem) return;
    if (contentBlocked) {
      showToast('请先完成当前扩写任务，再编辑正文', 'info');
      return;
    }
    if (actionBusy) return;
    setEditing(true);
    setIsPreviewing(false);
    setDraftContent(selectedContent);
  };

  const cancelEditing = () => {
    setEditing(false);
    setIsPreviewing(false);
    setDraftContent('');
  };

  const saveEditingContent = async () => {
    if (!selectedItem || !selectedLeaf) return;
    if (contentBlocked) {
      showToast('当前扩写任务正在运行或已暂停，暂不能保存正文', 'info');
      return;
    }
    if (actionBusy) return;
    setActionBusy('save');
    try {
      await onContentSaved(selectedItem, draftContent);
      setEditing(false);
      setIsPreviewing(false);
      setDraftContent('');
      showToast('正文已保存', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '正文保存失败', 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const outlineButtonDisabled = !state.originalPlanFile
    || !bidAnalysisReady
    || contentBlocked
    || actionBusy !== null
    || !isExpansionWorkflow;

  let taskDescription = !state.originalPlanFile
    ? '请先上传已有方案；解析完成后可生成目录，再开始还原与扩写。'
    : !hasOutline
      ? '原方案已解析。请在左侧生成目录，随后即可开始还原与扩写。'
      : !globalFactsReady
        ? '目录已生成。请先完成 STEP 04 全局事实设定，再回到本页开始还原与扩写。'
        : '点击右上角“还原原文并扩写”启动全文任务，或在左侧选择章节后“扩写本章”；任务在后台运行，刷新或切换步骤后可继续查看。';
  if (displayedTask) {
    const latestLog = displayedTaskLogs[displayedTaskLogs.length - 1] || '';
    if (displayedTask.status === 'paused') {
      taskDescription = '任务已暂停，可导出当前已完成内容，或点击右上角“继续扩写”从暂停处继续。';
    } else if (displayedTask.status === 'error') {
      taskDescription = displayedTask.error || latestLog || '任务失败，请查看日志后重试。';
    } else if (displayedTask.status === 'success') {
      taskDescription = displayedTaskKind === 'outline'
        ? (hasOutline ? `目录已生成：${model.leafCount} 个小节。` : '目录任务已结束但未返回目录，请重新提取或前往 STEP 03 检查。')
        : `扩写任务已完成：${model.completedCount}/${model.leafCount} 节有正文，共 ${model.totalWords.toLocaleString()} 字。`;
    } else if (displayedTaskKind === 'outline') {
      taskDescription = latestLog || '正在提取原方案目录并生成技术方案目录。';
    } else {
      const phase = contentStats?.phase;
      if (phase === 'restoring') {
        taskDescription = '正在按目录还原原方案原文，还原完成后会继续扩写。';
      } else if (phase === 'planning') {
        taskDescription = `正在编排正文结构，已完成 ${contentStats?.planning_completed || 0}/${contentStats?.planning_total || model.leafCount} 节。`;
      } else if (phase === 'expanding') {
        taskDescription = `正在补足字数，当前 ${Number(contentStats?.current_words ?? model.totalWords).toLocaleString()} 字。`;
      } else if (phase === 'generating') {
        taskDescription = `正在逐节还原并扩写，已有 ${model.completedCount}/${model.leafCount} 节正文。`;
      } else if (['original-auditing', 'auditing', 'table-cleaning', 'illustration-planning', 'illustration-generating'].includes(String(phase || ''))) {
        taskDescription = `正在进行${getExpansionPhaseLabel(phase)}。`;
      } else {
        taskDescription = latestLog || '正文生成任务正在运行。';
      }
    }
  }

  let primaryLabel = '还原原文并扩写';
  let primaryDisabled = false;
  let primaryTitle = '先还原原方案原文，再扩写全文';
  if (contentPausing) {
    primaryLabel = '暂停中...';
    primaryDisabled = true;
    primaryTitle = '正在等待当前 AI 请求完成';
  } else if (contentRunning) {
    primaryLabel = '暂停';
    primaryDisabled = actionBusy !== null;
    primaryTitle = '暂停当前扩写任务';
  } else if (contentPaused) {
    primaryLabel = actionBusy === 'resume' ? '继续中...' : '继续扩写';
    primaryDisabled = actionBusy !== null;
    primaryTitle = '从暂停处继续原方案还原与扩写';
  } else if (outlineInFlight) {
    primaryLabel = '目录生成中...';
    primaryDisabled = true;
    primaryTitle = '目录生成任务进行中，请等待完成';
  } else if (actionBusy === 'content') {
    primaryLabel = '正在启动...';
    primaryDisabled = true;
    primaryTitle = '正在启动后台任务';
  } else if (!state.originalPlanFile) {
    primaryLabel = '上传原方案';
    primaryDisabled = true;
    primaryTitle = '请先上传已有方案';
  } else if (!hasOutline) {
    primaryLabel = '生成目录';
    primaryDisabled = true;
    primaryTitle = '请先在左侧生成目录';
  } else if (!globalFactsReady) {
    primaryLabel = '完成全局事实后可扩写';
    primaryDisabled = true;
    primaryTitle = '请先完成 STEP 04 全局事实设定';
  } else if (contentFailed) {
    primaryLabel = allLeavesHaveContent ? '重试扩写' : '继续扩写';
    primaryDisabled = actionBusy !== null;
    primaryTitle = '重试或继续未完成的扩写任务';
  } else if (allLeavesHaveContent) {
    primaryLabel = '重新扩写全文';
    primaryDisabled = actionBusy !== null;
    primaryTitle = '清空当前正文并重新按目录还原与扩写';
  } else if (model.completedCount > 0) {
    primaryLabel = '继续扩写';
    primaryDisabled = actionBusy !== null;
    primaryTitle = '继续生成尚未完成的小节';
  }

  if (!isExpansionWorkflow) {
    return (
      <div className="plan-step-body content-generation-page expansion-page">
        <section className="content-generation-command-bar expansion-command-bar">
          <div>
            <span className="section-kicker">STEP 06</span>
            <strong>已有方案扩写</strong>
            <p>上传已经写好的技术方案，按原方案逐节还原并扩写，保留真实内容与项目事实。</p>
          </div>
          <div className="content-generation-actions">
            <button type="button" className="secondary-action" onClick={() => onGoToStep('document-analysis')}>回到选择标书</button>
            <button
              type="button"
              className="primary-action"
              onClick={() => {
                if (onSwitchWorkflow) onSwitchWorkflow();
                else showToast('请从左侧菜单进入“已有方案扩写”', 'info');
              }}
            >前往已有方案扩写</button>
          </div>
        </section>
        <section className="empty-panel expansion-intro-card">
          <span className="section-kicker">扩写改写</span>
          <h3>当前是“生成技术方案”模式</h3>
          <p>如果你已经有一份写好的技术方案，希望保留原文并扩写，请切换到独立的“已有方案扩写”工作流。普通生成模式下的目录、全局事实和正文不会被本页修改。</p>
        </section>
      </div>
    );
  }

  return (
    <div className="plan-step-body content-generation-page expansion-page">
      <section className="content-generation-command-bar expansion-command-bar">
        <div>
          <span className="section-kicker">STEP 06</span>
          <strong>已有方案扩写</strong>
          <p>上传并解析已有方案，按目录还原原文、逐节扩写；可在此查看任务进度、编辑结果并导出 Word。</p>
        </div>
        <div className="content-generation-stats" aria-label="已有方案扩写统计">
          <span><strong>{originalPlanFile ? originalPlanFile.markdownChars.toLocaleString() : '—'}</strong> 字原方案</span>
          <span><strong>{rateLabel}</strong> 还原率</span>
          <span><strong>{model.optimizedCount}/{model.leafCount}</strong> 已扩写</span>
          <span><strong>{model.totalWords.toLocaleString()}</strong> 字正文</span>
        </div>
        <div className="content-generation-actions">
          <button
            type="button"
            className="secondary-action"
            onClick={onExport}
            disabled={!hasOutline || contentRunning || contentPausing || exporting || actionBusy !== null}
            title={!hasOutline ? '请先生成目录' : contentRunning || contentPausing ? '扩写任务进行中，请暂停或完成后导出' : '选择导出模板并导出 Word'}
          >{exporting ? '导出中...' : '导出 Word'}</button>
          <button
            type="button"
            className="primary-action"
            onClick={handlePrimaryAction}
            disabled={primaryDisabled}
            title={primaryTitle}
          >{primaryLabel}</button>
        </div>
      </section>

      <div className="image-attachment-panel">
        <ImageAttachmentPicker
          drafts={fullAttachments}
          onChange={setFullAttachments}
          disabled={!multimodalEnabled || contentBlocked || actionBusy !== null}
        />
      </div>

      <section className="content-generation-workspace expansion-workspace">
        <aside className="content-outline-panel expansion-side-panel">
          <div className="analysis-result-head expansion-side-head">
            <div>
              <strong>原方案与目录</strong>
              <span>{model.leafCount} 个小节 · {model.completedCount} 节有正文</span>
            </div>
            <button
              type="button"
              className="secondary-action"
              onClick={() => void importOriginalPlan()}
              disabled={actionBusy !== null || contentBlocked}
              title={contentBlocked ? '请先结束或继续当前任务' : '上传或替换已有方案'}
            >{actionBusy === 'upload' ? '解析中...' : originalPlanFile ? '替换原方案' : '上传原方案'}</button>
          </div>
          <div className="expansion-side-tabs" role="tablist" aria-label="原方案与目录">
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'outline'}
              className={`expansion-side-tab${leftTab === 'outline' ? ' is-active' : ''}`}
              onClick={() => setLeftTab('outline')}
            >章节大纲</button>
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'original'}
              className={`expansion-side-tab${leftTab === 'original' ? ' is-active' : ''}`}
              onClick={() => setLeftTab('original')}
            >原方案原文</button>
          </div>
          <div className="expansion-side-body">
            {leftTab === 'original' ? (
              originalPlanFile ? (
                <>
                  <div className="expansion-original-file">
                    <div className="technical-document-file-pill">
                      <div className="technical-document-file-icon">MD</div>
                      <div className="technical-document-file-info">
                        <strong>{originalPlanFile.fileName}</strong>
                        <span>{[originalPlanFile.parserLabel, `${originalPlanFile.markdownChars} 字`].filter(Boolean).join(' · ')}</span>
                      </div>
                    </div>
                  </div>
                  <p className="expansion-restoration-line">
                    已还原章节 {model.restoredCount}/{model.leafCount}
                    {typeof restoration?.restored_segments === 'number' && typeof restoration?.total_segments === 'number'
                      ? ` · 原文段 ${restoration.restored_segments}/${restoration.total_segments}`
                      : ''}
                    {typeof restoration?.restored_images === 'number' && typeof restoration?.total_images === 'number'
                      ? ` · 原图 ${restoration.restored_images}/${restoration.total_images}`
                      : ''}
                  </p>
                  {originalMarkdownLoading ? (
                    <div className="markdown-empty-state expansion-original-empty">
                      <strong>正在读取原方案正文...</strong>
                      <p>文件较大时需要稍等片刻。</p>
                    </div>
                  ) : originalMarkdown ? (
                    <MarkdownFullscreenViewer
                      className="markdown-viewer content-generation-output expansion-markdown-viewer"
                      title="原方案原文全屏预览"
                    >
                      <MarkdownRenderer>{originalMarkdown}</MarkdownRenderer>
                    </MarkdownFullscreenViewer>
                  ) : (
                    <div className="markdown-empty-state expansion-original-empty">
                      <strong>原方案正文为空</strong>
                      <p>请替换为解析后正文非空的已有方案。</p>
                    </div>
                  )}
                </>
              ) : (
                <div className="expansion-upload-card">
                  <div className="technical-document-empty-upload">
                    <strong>等待上传原方案</strong>
                    <span>支持 Word、PDF、Markdown、TXT 等文档；解析后在这里展示原文，扩写时作为还原底稿。</span>
                  </div>
                  <button
                    type="button"
                    className="primary-action"
                    onClick={() => void importOriginalPlan()}
                    disabled={actionBusy !== null || contentBlocked}
                  >{actionBusy === 'upload' ? '解析中...' : '选择已有方案'}</button>
                </div>
              )
            ) : (
              <>
                {!originalPlanFile ? (
                  <div className="expansion-upload-card">
                    <div className="technical-document-empty-upload">
                      <strong>请先上传原方案</strong>
                      <span>已有方案是扩写的基础。上传并解析后，才能提取目录、还原原文和扩写。</span>
                    </div>
                    <button
                      type="button"
                      className="primary-action"
                      onClick={() => void importOriginalPlan()}
                      disabled={actionBusy !== null || contentBlocked}
                    >{actionBusy === 'upload' ? '解析中...' : '选择已有方案'}</button>
                  </div>
                ) : !hasOutline ? (
                  <div className="expansion-outline-setup">
                    <span className="section-kicker">从原方案生成目录</span>
                    <strong>先提取旧目录，再决定是否补充</strong>
                    <p>目录生成后会清空旧的章节正文；后续可在目录页调整章节顺序与内容。</p>
                    <label className="expansion-outline-mode">
                      <input
                        type="radio"
                        name="expansion-outline-mode"
                        checked={outlineExpansionMode === 'original-only'}
                        onChange={() => setOutlineExpansionMode('original-only')}
                        disabled={contentBlocked || actionBusy !== null}
                      />
                      <span>
                        <strong>仅使用原方案目录</strong>
                        <small>提取并补漏原方案目录，不结合 AI 额外补充章节。</small>
                      </span>
                    </label>
                    <label className="expansion-outline-mode">
                      <input
                        type="radio"
                        name="expansion-outline-mode"
                        checked={outlineExpansionMode === 'ai-complement'}
                        onChange={() => setOutlineExpansionMode('ai-complement')}
                        disabled={contentBlocked || actionBusy !== null}
                      />
                      <span>
                        <strong>AI 基于原方案补充</strong>
                        <small>保留原方案一级目录，结合招标评分项补充缺失章节。</small>
                      </span>
                    </label>
                    <div className="expansion-outline-actions">
                      <button
                        type="button"
                        className="primary-action"
                        onClick={() => void generateOutline()}
                        disabled={outlineButtonDisabled}
                        title={!bidAnalysisReady
                          ? '请先完成 STEP 02 招标文件解析'
                          : contentBlocked
                            ? '请先结束或继续当前任务'
                            : '从原方案提取并生成目录'}
                      >{actionBusy === 'outline' ? '正在启动...' : outlineTask?.status === 'error' ? '重新提取目录' : '生成目录'}</button>
                      <button
                        type="button"
                        className="secondary-action"
                        onClick={() => onGoToStep('outline-generation')}
                        disabled={contentBlocked || actionBusy !== null}
                      >去目录生成页</button>
                    </div>
                    {!bidAnalysisReady && <p className="expansion-hint">需要先完成 STEP 02 招标文件解析，目录提取才能使用项目概况和评分项。</p>}
                    {outlineTask?.status === 'error' && (
                      <p className="expansion-task-error">上次目录生成失败：{outlineTask.error || '请查看 STEP 06 任务日志'}</p>
                    )}
                    {outlineTask?.status === 'success' && !hasOutline && (
                      <p className="expansion-hint">目录任务已结束但未返回目录，请检查 STEP 03 目录生成页或重新生成。</p>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="expansion-outline-summary">
                      <span>共 {model.leafCount} 个小节，已扩写 {model.optimizedCount} 节</span>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => onGoToStep('outline-generation')}
                        disabled={contentBlocked || actionBusy !== null}
                      >调整目录</button>
                    </div>
                    <div className="content-outline-list expansion-outline-list">
                      {model.rows.map((row) => (
                        <div
                          className="content-outline-node"
                          style={{ '--content-level': row.depth } as CSSProperties}
                          key={row.id}
                        >
                          <button
                            type="button"
                            className={`content-outline-item is-${row.status}${selectedItemId === row.id ? ' is-active' : ''}`}
                            onClick={() => {
                              if (!row.isLeaf) return;
                              setSelectedItemId(row.id);
                            }}
                            disabled={!row.isLeaf}
                            title={row.isLeaf ? `查看 ${row.id} ${row.title}` : `${row.childCount} 个子节点`}
                          >
                            <span className="content-outline-dot" />
                            <span className="content-outline-text">
                              <strong>{row.id} {row.title}</strong>
                              <small>{row.isLeaf
                                ? `${row.words.toLocaleString()} 字${row.restored ? ` · 原方案 ${row.restoredSegments} 段` : ''}`
                                : `${row.childCount} 个子节点 · ${row.words.toLocaleString()} 字`}</small>
                            </span>
                            <em>{row.statusLabel}</em>
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </aside>

        <article className="content-reader-panel expansion-reader-panel">
          <div className="content-reader-head">
            <div>
              <span className="section-kicker">扩写工作区</span>
              <strong>{selectedLeaf ? `${selectedLeaf.id} ${selectedLeaf.title}` : '选择章节'}</strong>
              <p>{selectedLeaf
                ? selectedLeaf.restored
                  ? `原方案已还原 ${selectedLeaf.restoredSegments} 段${selectedLeaf.sourceTitles.length ? `：${selectedLeaf.sourceTitles.join('、')}` : ''}。可在本章扩写要求中指定重点，扩写后会保留原文事实。`
                  : '本章节暂未关联原方案原文段，将按招标解析与全局事实生成。'
                : '生成目录后，在左侧选择章节扩写、编辑和保存正文。'}</p>
            </div>
            <div className="content-reader-actions">
              <span className={`content-status-badge is-${selectedLeaf?.status || 'idle'}`}>{selectedLeaf?.statusLabel || '待生成'}</span>
              {editing ? (
                <>
                  <button
                    type="button"
                    className={isPreviewing ? 'secondary-action' : 'primary-action'}
                    onClick={() => setIsPreviewing((value) => !value)}
                  >{isPreviewing ? '编辑' : '预览'}</button>
                  <button
                    type="button"
                    className="primary-action"
                    onClick={() => void saveEditingContent()}
                    disabled={contentBlocked || actionBusy !== null}
                  >{actionBusy === 'save' ? '保存中...' : '保存'}</button>
                  <button type="button" className="secondary-action" onClick={cancelEditing} disabled={actionBusy === 'save'}>取消</button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="secondary-action"
                    onClick={startEditing}
                    disabled={!selectedLeaf || contentBlocked || actionBusy !== null}
                  >编辑</button>
                  <button
                    type="button"
                    className="primary-action"
                    onClick={() => openChapterRequirement(selectedLeaf)}
                    disabled={!selectedLeaf || contentBlocked || actionBusy !== null}
                  >扩写本章</button>
                </>
              )}
            </div>
          </div>

          <section className={`expansion-task-card${displayedTask?.status === 'error' ? ' is-error' : ''}`}>
            <div className="expansion-task-head">
              <div>
                <span className="section-kicker">任务进度</span>
                <strong>{displayedTaskKind === 'outline' ? '目录生成' : displayedTaskKind === 'content' ? '原方案还原与扩写' : '任务状态'}</strong>
              </div>
              {displayedTask && (
                <span className={`content-status-badge is-${displayedTask.status === 'paused' ? 'partial' : displayedTask.status === 'pausing' ? 'running' : displayedTask.status}`}>
                  {getExpansionTaskStatusLabel(displayedTask.status)}
                </span>
              )}
            </div>
            {displayedTask ? (
              <>
                <div className="expansion-task-progress-row">
                  <div
                    className="content-generation-progress-track"
                    role="progressbar"
                    aria-label="扩写任务进度"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={displayedTaskProgress}
                  >
                    <span style={{ width: `${displayedTaskProgress}%` }} />
                  </div>
                  <strong>{displayedTaskProgress}%</strong>
                </div>
                <p className="expansion-task-description">{taskDescription}</p>
                {displayedTaskKind === 'content' && (
                  <div className="expansion-task-metrics">
                    <span><b>阶段</b>{getExpansionPhaseLabel(contentStats?.phase)}</span>
                    <span><b>正文</b>{Number(contentStats?.current_words ?? model.totalWords).toLocaleString()} 字</span>
                    <span><b>还原率</b>{rateLabel}</span>
                  </div>
                )}
                {displayedTask.error && <p className="expansion-task-error">{displayedTask.error}</p>}
                {displayedTaskLogs.length > 0 && (
                  <details className="expansion-task-logs">
                    <summary>任务日志 · {displayedTaskLogs.length}</summary>
                    <pre>{displayedTaskLogs.slice(-40).join('\n')}</pre>
                  </details>
                )}
              </>
            ) : (
              <p className="expansion-task-description">{taskDescription}</p>
            )}
          </section>

          <div className="expansion-reader-body">
            {selectedLeaf && selectedItem ? (
              editing ? (
                isPreviewing ? (
                  <MarkdownFullscreenViewer
                    className="markdown-viewer content-generation-output expansion-chapter-output"
                    title={`${selectedLeaf.id} ${selectedLeaf.title}预览`}
                  >
                    {draftContent.trim()
                      ? <MarkdownRenderer>{draftContent}</MarkdownRenderer>
                      : <p className="content-editor-empty">暂无预览内容</p>}
                  </MarkdownFullscreenViewer>
                ) : (
                  <MarkdownEditor
                    value={draftContent}
                    onChange={setDraftContent}
                    placeholder="输入 Markdown 正文..."
                    disabled={contentBlocked || actionBusy === 'save'}
                    fullscreenTitle={`${selectedLeaf.id} ${selectedLeaf.title}编辑`}
                  />
                )
              ) : selectedContent.trim() ? (
                <MarkdownFullscreenViewer
                  className="markdown-viewer content-generation-output expansion-chapter-output"
                  title={`${selectedLeaf.id} ${selectedLeaf.title}全屏查看`}
                >
                  <MarkdownRenderer>{selectedContent}</MarkdownRenderer>
                </MarkdownFullscreenViewer>
              ) : (
                <div className="markdown-empty-state content-generation-empty">
                  <strong>本章节待扩写</strong>
                  <p>点击“扩写本章”可填写扩写重点；也可以使用右上角按钮对整个目录执行原方案还原与扩写。</p>
                </div>
              )
            ) : (
              <div className="markdown-empty-state content-generation-empty">
                <strong>{hasOutline ? '选择左侧章节' : '尚未生成目录'}</strong>
                <p>{hasOutline
                  ? '左侧目录已生成，选择叶子小节查看原文还原情况、扩写结果并编辑正文。'
                  : state.originalPlanFile
                    ? '在左侧选择目录使用方式并生成目录，随后即可逐节扩写。'
                    : '先上传已有方案，解析后生成目录，再开始逐节还原与扩写。'}</p>
              </div>
            )}
          </div>
        </article>
      </section>

      <Dialog.Root
        open={Boolean(requirementItem)}
        onOpenChange={(open) => {
          if (!open && actionBusy !== 'chapter') {
            setRequirementItem(null);
            setRequirement('');
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className="content-regenerate-card expansion-requirement-card">
            <div className="content-regenerate-card-head">
              <span className="section-kicker">章节扩写</span>
              <Dialog.Title>{requirementItem ? `${requirementItem.id} ${requirementItem.title}` : '扩写本章'}</Dialog.Title>
              <Dialog.Description>可填写本次扩写重点；留空则按当前全局事实与章节计划扩写。原方案还原内容会作为底稿保留。</Dialog.Description>
            </div>
            <textarea
              value={requirement}
              onChange={(event) => setRequirement(event.target.value)}
              placeholder="例如：补充实施步骤、质量保障与风险应对；结合项目实际，不要编造资质或业绩。"
              disabled={actionBusy === 'chapter'}
            />
            <ImageAttachmentPicker
              drafts={chapterAttachments}
              onChange={setChapterAttachments}
              disabled={!multimodalEnabled || actionBusy === 'chapter'}
            />
            <div className="content-regenerate-actions">
              <button
                type="button"
                className="secondary-action"
                onClick={() => {
                  setRequirementItem(null);
                  setRequirement('');
                }}
                disabled={actionBusy === 'chapter'}
              >取消</button>
              <button
                type="button"
                className="primary-action"
                onClick={() => void startChapterExpansion()}
                disabled={actionBusy === 'chapter'}
              >{actionBusy === 'chapter' ? '正在启动...' : '开始扩写本章'}</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {confirmDialog}
    </div>
  );
}

export default ExistingPlanExpandPage;
