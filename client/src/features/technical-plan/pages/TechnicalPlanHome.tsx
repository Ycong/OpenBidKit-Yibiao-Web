import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DocumentAnalysisPage from './DocumentAnalysisPage';
import BidAnalysisPage from './BidAnalysisPage';
import OutlineEditPage from './OutlineEditPage';
import GlobalFactsPage from './GlobalFactsPage';
import ContentEditPage from './ContentEditPage';
import ExistingPlanExpandPage from './ExistingPlanExpandPage';
import AgentQuestionDialog from '../components/AgentQuestionDialog';
import { TemplatePreview } from '../../export-format/pages/ExportFormatPage';
import { useTechnicalPlanWorkflow } from '../hooks/useTechnicalPlanWorkflow';
import { useBidAnalysisCatalog } from '../hooks/useBidAnalysisCatalog';
import { ToolbarArrowLeftIcon, ToolbarArrowRightIcon, ToolbarDocumentIcon, useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import { Button, buttonVariants, Input, Stepper, WorkflowActionBar, type StepperProps } from '../../../shared/ui/primitives';
import { useProject } from '../../../app/ProjectContext';
import { updateProject } from '../../../shared/api/projects';
import { answerAgentQuestion, getPendingAgentQuestion, type AgentPendingQuestion } from '../../../shared/api/agent';
import { sseManager } from '../../../shared/api/sse';
import type { BackgroundTaskState, BidAnalysisTasks, ContentGenerationOptions, GlobalFactGroupState, SaveOutlineRequest, TechnicalPlanState, TechnicalPlanStep, TechnicalPlanWorkflowKind } from '../types';
import type { OutlineData, OutlineItem, WordExportProgressEvent } from '../../../shared/types';
import type { ExportFormatConfig, ExportTemplateRecord } from '../../../shared/types/exportFormat';
import { DEFAULT_EXPORT_FORMAT } from '../../../shared/types/exportFormat';
import type { SectionId } from '../../../shared/types/navigation';
import { buildExportFormatCssVars } from '../../../shared/utils/exportFormatCss';
import { shouldBlockSubjectIdentityBeforeNext } from '../utils/subjectIdentity';
import { responseDeviationApi } from '../../../shared/api/response-deviation';
import type { ResponseDeviationAvailability } from '../../response-deviation/types';
import { writeResponseDeviationIntent } from '../../response-deviation/utils/navigationIntent';

interface TechnicalPlanHomeProps {
  workflowKind: TechnicalPlanWorkflowKind;
  registerLeaveGuard?: (guard: ((nextSection?: string) => Promise<boolean>) | null) => void;
  onSectionChange?: (section: SectionId) => void;
  urlStep?: string;
  onStepChange?: (step: string, options?: { replace?: boolean }) => void;
}

interface OutlineSortGuard {
  hasUnsavedSort: () => boolean;
  saveSort: () => Promise<void>;
  discardSort: () => void;
}

interface WorkflowSwitchRequest {
  from: TechnicalPlanWorkflowKind;
  to: TechnicalPlanWorkflowKind;
  navigateBackOnCancel: boolean;
}

const steps: TechnicalPlanStep[] = [
  'document-analysis',
  'bid-analysis',
  'outline-generation',
  'global-facts',
  'content-edit',
  'expand',
];

const stepLabels: Record<TechnicalPlanStep, string> = {
  'document-analysis': '选择标书',
  'bid-analysis': '招标文件解析',
  'outline-generation': '目录生成',
  'global-facts': '全局事实设定',
  'content-edit': '生成正文',
  expand: '扩写改写',
};

const resetState = {
  workflowKind: 'technical-plan' as TechnicalPlanWorkflowKind,
  step: 'document-analysis' as TechnicalPlanStep,
  tenderFile: null,
  tenderFiles: [],
  originalPlanFile: null,
  projectOverview: '',
  techRequirements: '',
  bidAnalysisMode: 'key' as const,
  bidAnalysisSelectedTaskIds: [] as string[],
  bidAnalysisTasks: {},
  bidAnalysisProgress: 0,
  bidSectionMode: 'single' as const,
  bidSectionAutoEnabled: false,
  bidSectionAutoMode: null,
  bidSections: [],
  bidSectionExtractionStatus: 'idle' as const,
  bidSectionExtractionError: undefined,
  outlineMode: 'aligned' as const,
  outlineExpansionMode: 'ai-complement' as const,
  mirrorProcurementEnabled: true,
  outlineWordControlOptions: {
    minWordsWan: 0,
    maxWordsWan: 0,
    wordsPerSectionWan: 0,
    forceSectionWords: false,
  },
  referenceKnowledgeDocumentIds: [] as string[],
  bidSectionExtractionTask: undefined,
  bidAnalysisTask: undefined,
  outlineGenerationTask: undefined,
  globalFactsTask: undefined,
  globalFacts: [] as GlobalFactGroupState[],
  contentGenerationTask: undefined,
  contentGenerationOptions: undefined,
  contentGenerationSections: {},
  contentGenerationPlans: {},
  contentIllustrationPlan: undefined,
  contentGenerationRuntime: undefined,
  outlineData: null,
};

function collectLeafItems(items: OutlineItem[]): OutlineItem[] {
  return items.flatMap((item) => item.children?.length ? collectLeafItems(item.children) : [item]);
}

function countMermaidDiagrams(content: string) {
  const mermaidBlocks = (String(content || '').match(/```mermaid[\s\S]*?```/gi) || []).length;
  const mermaidInkImages = (String(content || '').match(/https:\/\/mermaid\.ink\/img\//gi) || []).length;
  return mermaidBlocks + mermaidInkImages;
}

function countOutlineMermaidDiagrams(items: OutlineItem[]) {
  return collectLeafItems(items).reduce((sum, item) => sum + countMermaidDiagrams(item.content || ''), 0);
}

interface ExportProgressState {
  open: boolean;
  running: boolean;
  progress: number;
  message: string;
  warnings: string[];
  mermaidCount: number;
  filePath?: string;
  error?: string;
}

const initialExportProgress: ExportProgressState = {
  open: false,
  running: false,
  progress: 0,
  message: '',
  warnings: [],
  mermaidCount: 0,
};

const MAX_UI_TASK_LOGS = 80;

function hasOwnField<T extends object>(value: T, field: PropertyKey) {
  return Object.prototype.hasOwnProperty.call(value, field);
}

function trimTaskLogs(task?: BackgroundTaskState): BackgroundTaskState | undefined {
  if (!task?.logs || task.logs.length <= MAX_UI_TASK_LOGS) {
    return task;
  }

  return { ...task, logs: task.logs.slice(-MAX_UI_TASK_LOGS) };
}

// P0 新增的后台任务状态字段（由 SSE 快照直接回写到 TechnicalPlanState）。
const SIDE_TASK_FIELD_BY_TYPE: Record<string, keyof TechnicalPlanState> = {
  'bid-template-extraction': 'bidTemplateExtractionTask',
  'bid-template-rule-tables': 'bidTemplateRuleTablesTask',
  'bid-template-auto-fill': 'bidTemplateAutoFillTask',
  'business-tables-generation': 'businessTablesGenerationTask',
  'outline-adjustment': 'outlineAdjustmentTask',
  'global-facts-adjustment': 'globalFactsAdjustmentTask',
};

// 这些任务会通过各自 runner 直接改写工作区数据，完成时需重新拉取完整技术方案状态。
const SIDE_TASK_STATE_REFRESH_FIELDS: Array<keyof TechnicalPlanState> = [
  'businessTablesGenerationTask',
  'outlineAdjustmentTask',
  'globalFactsAdjustmentTask',
];

const TASK_STATE_FIELDS: Array<keyof TechnicalPlanState> = [
  'bidSectionExtractionTask',
  'bidAnalysisTask',
  'bidTemplateExtractionTask',
  'bidTemplateRuleTablesTask',
  'bidTemplateAutoFillTask',
  'businessTablesGenerationTask',
  'outlineGenerationTask',
  'outlineNodeClassificationTask',
  'outlineAdjustmentTask',
  'globalFactsTask',
  'globalFactsAdjustmentTask',
  'contentGenerationTask',
  'bidDocumentAdjustmentTask',
];

function areRequiredBidAnalysisTasksReady(tasks: BidAnalysisTasks, requiredIds: string[]) {
  return requiredIds.every((id) => {
    const state = tasks[id];
    return state?.status === 'success' && state.content.trim();
  });
}

function workflowKindFromSection(section?: string): TechnicalPlanWorkflowKind | null {
  if (section === 'technical-plan') return 'technical-plan';
  if (section === 'existing-plan-expansion') return 'existing-plan-expansion';
  return null;
}

function workflowLabel(kind: TechnicalPlanWorkflowKind) {
  return kind === 'existing-plan-expansion' ? '已有方案扩写' : '生成技术方案';
}

function hasRunningTechnicalPlanTask(state: TechnicalPlanState) {
  return TASK_STATE_FIELDS.some((field) => {
    const task = state[field] as BackgroundTaskState | undefined;
    return task?.status === 'running' || task?.status === 'pausing';
  });
}

function hasWorkflowSpecificProgress(state: TechnicalPlanState) {
  return Boolean(
    state.originalPlanFile
    || state.bidSectionMode === 'multiple'
    || state.bidSections.length > 0
    || state.bidSectionExtractionTask
    || state.outlineData
    || state.globalFacts.length > 0
    || Object.keys(state.contentGenerationSections || {}).length > 0
    || Object.keys(state.contentGenerationPlans || {}).length > 0
    || state.contentIllustrationPlan
    || state.contentGenerationRuntime
    || state.contentGenerationOptions
    || state.outlineGenerationTask
    || state.globalFactsTask
    || state.contentGenerationTask
    || ['outline-generation', 'global-facts', 'content-edit', 'expand'].includes(state.step),
  );
}

function updateOutlineItemContent(items: OutlineItem[], itemId: string, content: string): OutlineItem[] {
  return items.map((item) => {
    if (item.id === itemId) {
      return { ...item, content };
    }

    return item.children?.length
      ? { ...item, children: updateOutlineItemContent(item.children, itemId, content) }
      : item;
  });
}

function TechnicalPlanHome({ workflowKind, registerLeaveGuard, onSectionChange, urlStep, onStepChange }: TechnicalPlanHomeProps) {
  const { hydrated, state, setState } = useTechnicalPlanWorkflow();
  const { showToast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const { activeProject, refresh: refreshProject } = useProject();
  const projectId = activeProject?.id ?? null;
  const bidderName = activeProject?.bidderName ?? '';
  const subjectIdentityPromptKey = projectId ? `yibiao_subject_identity_prompt_${projectId}` : undefined;
  const handleBidderNameChange = useCallback((value: string) => {
    if (!projectId) return Promise.resolve();
    return updateProject(projectId, { bidderName: value }).then(() => {
      refreshProject();
    }).catch((error) => {
      showToast(error instanceof Error ? error.message : '保存我方公司全称失败', 'error');
      throw error;
    });
  }, [projectId, refreshProject, showToast]);
  const subjectReplacements = activeProject?.subjectReplacements ?? [];
  const handleSubjectReplacementsChange = useCallback((list: import('../../../shared/api/projects').SubjectReplacement[]) => {
    if (!projectId) return Promise.resolve();
    return updateProject(projectId, { subjectReplacements: list }).then(() => {
      refreshProject();
    }).catch((error) => {
      showToast(error instanceof Error ? error.message : '保存代称替换表失败', 'error');
      throw error;
    });
  }, [projectId, refreshProject, showToast]);
  // 采购人（甲方）名称：从投标分析 partAInfo 结果里取 company_name（扫描所有任务 JSON）。
  const bidAnalysisBuyerName = useMemo(() => {
    const tasks = state.bidAnalysisTasks;
    if (!tasks) return '';
    for (const task of Object.values(tasks)) {
      if (task.status !== 'success' || !task.content) continue;
      try {
        const obj = JSON.parse(task.content);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          const v = (obj as Record<string, unknown>).company_name;
          if (typeof v === 'string' && v.trim()) return v.trim();
        }
      } catch {
        /* 忽略非 JSON 内容 */
      }
    }
    return '';
  }, [state.bidAnalysisTasks]);
  const [tenderMarkdown, setTenderMarkdown] = useState('');
  const [originalPlanMarkdown, setOriginalPlanMarkdown] = useState('');
  const [exportProgress, setExportProgress] = useState<ExportProgressState>(initialExportProgress);
  const [exportFormat, setExportFormat] = useState<ExportFormatConfig>(DEFAULT_EXPORT_FORMAT);
  const [exportTemplateDialogOpen, setExportTemplateDialogOpen] = useState(false);
  const [exportTemplates, setExportTemplates] = useState<ExportTemplateRecord[]>([]);
  const [exportTemplatesLoading, setExportTemplatesLoading] = useState(false);
  const [exportTemplateSearch, setExportTemplateSearch] = useState('');
  const [selectedExportTemplateId, setSelectedExportTemplateId] = useState('');
  const [sortLeaveDialogOpen, setSortLeaveDialogOpen] = useState(false);
  const [savingSortBeforeLeave, setSavingSortBeforeLeave] = useState(false);
  const [workflowSwitchRequest, setWorkflowSwitchRequest] = useState<WorkflowSwitchRequest | null>(null);
  const [switchingWorkflow, setSwitchingWorkflow] = useState(false);
  const [subjectIdentityOpenSignal, setSubjectIdentityOpenSignal] = useState(0);
  const [agentQuestion, setAgentQuestion] = useState<AgentPendingQuestion | null>(null);
  const [answeringAgentQuestion, setAnsweringAgentQuestion] = useState(false);
  const [responseDeviationAvailability, setResponseDeviationAvailability] = useState<ResponseDeviationAvailability | null>(null);
  const sortGuardRef = useRef<OutlineSortGuard | null>(null);
  const sortLeaveResolverRef = useRef<((allowed: boolean) => void) | null>(null);
  const workflowSwitchResolverRef = useRef<((allowed: boolean) => void) | null>(null);
  const skippedWorkflowSwitchPromptRef = useRef<TechnicalPlanWorkflowKind | null>(null);
  const lastExecutedWorkflowSwitchRef = useRef<TechnicalPlanWorkflowKind | null>(null);
  const refreshedSideTaskIdsRef = useRef<Set<string>>(new Set());
  const activeIndex = steps.indexOf(state.step);
  const { tasks: bidAnalysisCatalogTasks } = useBidAnalysisCatalog();
  const requiredBidAnalysisTaskIds = useMemo(
    () => bidAnalysisCatalogTasks.filter((task) => task.required).map((task) => task.id),
    [bidAnalysisCatalogTasks],
  );
  const requiredBidAnalysisReady = areRequiredBidAnalysisTasksReady(state.bidAnalysisTasks, requiredBidAnalysisTaskIds);
  const isBidSectionExtractionRunning = state.bidSectionExtractionTask?.status === 'running' || state.bidSectionExtractionTask?.status === 'pausing';
  const isBidAnalysisTaskRunning = state.bidAnalysisTask?.status === 'running' || state.bidAnalysisTask?.status === 'pausing';
  const selectedBidSectionValid = state.bidSectionMode !== 'multiple'
    || Boolean(state.tenderFile?.selectedSectionId && state.bidSections.some((section) => section.id === state.tenderFile?.selectedSectionId));
  const autoSectionReady = !state.bidSectionAutoEnabled || state.bidSectionAutoMode === state.bidSectionMode;
  const bidSectionReady = autoSectionReady && (state.bidSectionMode !== 'multiple'
    || (state.bidSectionExtractionStatus === 'success' && !isBidSectionExtractionRunning && selectedBidSectionValid));
  const bidAnalysisReady = requiredBidAnalysisReady && !isBidAnalysisTaskRunning && bidSectionReady;
  const globalFactsReady = state.globalFacts.length > 0 && state.globalFactsTask?.status === 'success';
  const contentTaskStatus = state.contentGenerationTask?.status;
  const isContentGenerating = contentTaskStatus === 'running' || contentTaskStatus === 'pausing';
  const hasOtherTaskRunning = TASK_STATE_FIELDS.some((field) => {
    if (field === 'contentGenerationTask') return false;
    const task = state[field] as BackgroundTaskState | undefined;
    return task?.status === 'running' || task?.status === 'pausing';
  });
  const isContentPaused = contentTaskStatus === 'paused';
  const isExporting = exportProgress.running;
  const shouldPromptResponseDeviation = Boolean(responseDeviationAvailability?.available
    && (!responseDeviationAvailability.workspaceExists || responseDeviationAvailability.workspaceStatus === 'stale'));
  const filteredExportTemplates = useMemo(() => {
    const keyword = exportTemplateSearch.trim().toLowerCase();
    if (!keyword) return exportTemplates;
    return exportTemplates.filter((template) => template.template_name.toLowerCase().includes(keyword));
  }, [exportTemplateSearch, exportTemplates]);

  useEffect(() => {
    if (workflowKind !== 'technical-plan' || state.step !== 'content-edit' || !projectId) {
      setResponseDeviationAvailability(null);
      return;
    }
    let alive = true;
    void responseDeviationApi.availability()
      .then((result) => { if (alive) setResponseDeviationAvailability(result); })
      .catch(() => { if (alive) setResponseDeviationAvailability(null); });
    return () => { alive = false; };
  }, [workflowKind, state.step, projectId, state.tenderFile?.selectedSectionId]);
  const selectedExportTemplate = filteredExportTemplates.find((template) => template.template_id === selectedExportTemplateId) || filteredExportTemplates[0] || null;
  const exportTemplatePreviewStyle = useMemo(() => buildExportFormatCssVars(selectedExportTemplate?.config || exportFormat), [exportFormat, selectedExportTemplate]);
  const requiresOriginalPlan = workflowKind === 'existing-plan-expansion';
  const isNextDisabled = activeIndex >= steps.length - 1
    || (state.step === 'document-analysis' && (!state.tenderFile || (requiresOriginalPlan && !state.originalPlanFile)))
    || (state.step === 'bid-analysis' && !bidAnalysisReady)
    || (state.step === 'outline-generation' && !state.outlineData)
    || (state.step === 'global-facts' && !globalFactsReady);
  const nextTooltip = state.step === 'document-analysis' && !state.tenderFile
      ? '上传完招标文件后才能进入下一步'
      : state.step === 'document-analysis' && requiresOriginalPlan && !state.originalPlanFile
        ? '上传完原方案后才能进入下一步'
        : state.step === 'bid-analysis' && isBidSectionExtractionRunning
          ? '多标段识别任务仍在运行，请等待当前任务结束'
          : state.step === 'bid-analysis' && !autoSectionReady
            ? '正在等待自动识别单标段或多标段'
            : state.step === 'bid-analysis' && state.bidSectionMode === 'multiple' && state.bidSectionExtractionStatus === 'error'
            ? '请重新识别标段或切回单标段'
            : state.step === 'bid-analysis' && state.bidSectionMode === 'multiple' && !selectedBidSectionValid
              ? '请先选择本次投标范围'
              : state.step === 'bid-analysis' && isBidAnalysisTaskRunning
                ? '招标文件解析任务仍在运行，请等待当前任务结束'
                : state.step === 'bid-analysis' && !requiredBidAnalysisReady
                  ? '招标文件解析完成后才能进入目录生成'
                  : state.step === 'outline-generation' && !state.outlineData
                    ? '目录生成完成后才能进入全局事实设定'
                    : state.step === 'global-facts' && !globalFactsReady
                      ? '全局事实设定完成后才能进入正文生成'
                      : activeIndex >= steps.length - 1
                        ? '当前已经是最后一步'
                        : `进入${stepLabels[steps[activeIndex + 1]]}`;

  useEffect(() => {
    let cancelled = false;
    getPendingAgentQuestion()
      .then((question) => {
        if (!cancelled) setAgentQuestion(question);
      })
      .catch(() => {
        if (!cancelled) setAgentQuestion(null);
      });
    const unsubscribe = sseManager.subscribe('agent-question', (data) => {
      if (!data || typeof data !== 'object' || !('question_id' in data)) {
        setAgentQuestion(null);
        return;
      }
      setAgentQuestion(data as AgentPendingQuestion);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [projectId]);

  const submitAgentQuestionAnswer = useCallback(async (optionId: string) => {
    if (!agentQuestion || !optionId) return;
    setAnsweringAgentQuestion(true);
    try {
      await answerAgentQuestion({ question_id: agentQuestion.question_id, option_id: optionId });
      setAgentQuestion(null);
      showToast('已提交选择，后台任务将继续执行', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '提交选择失败', 'error');
    } finally {
      setAnsweringAgentQuestion(false);
    }
  }, [agentQuestion, showToast]);

  const deferAgentQuestion = useCallback(() => {
    if (!agentQuestion) return;
    const deferOption = agentQuestion.options.find((option) => option.id === 'defer' || /稍后|暂停|处理/.test(option.label || ''));
    const optionId = deferOption?.id || deferOption?.label || agentQuestion.options[0]?.id || '';
    if (optionId) {
      void submitAgentQuestionAnswer(optionId);
    }
  }, [agentQuestion, submitAgentQuestionAnswer]);

  const resolveSortLeave = (allowed: boolean) => {
    sortLeaveResolverRef.current?.(allowed);
    sortLeaveResolverRef.current = null;
    setSortLeaveDialogOpen(false);
  };

  const executeWorkflowSwitch = useCallback(async (targetWorkflowKind: TechnicalPlanWorkflowKind) => {
    if (!window.yibiao?.technicalPlan.switchWorkflowKind) {
      showToast('技术方案工作流切换服务尚未初始化', 'error');
      return false;
    }

    try {
      setSwitchingWorkflow(true);
      const saved = await window.yibiao.technicalPlan.switchWorkflowKind(targetWorkflowKind);
      lastExecutedWorkflowSwitchRef.current = targetWorkflowKind;
      setState((prev) => ({ ...prev, ...saved, workflowKind: targetWorkflowKind }));
      setOriginalPlanMarkdown('');
      showToast(`已切换到${workflowLabel(targetWorkflowKind)}`, 'success');
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : '切换技术方案工作流失败', 'error');
      return false;
    } finally {
      setSwitchingWorkflow(false);
    }
  }, [setState, showToast]);

  const resolveWorkflowSwitch = useCallback((allowed: boolean) => {
    const request = workflowSwitchRequest;
    workflowSwitchResolverRef.current?.(allowed);
    workflowSwitchResolverRef.current = null;
    setWorkflowSwitchRequest(null);
    if (!allowed && request?.navigateBackOnCancel) {
      skippedWorkflowSwitchPromptRef.current = request.to;
      onSectionChange?.(request.from);
    }
  }, [onSectionChange, workflowSwitchRequest]);

  const openWorkflowSwitchDialog = useCallback((targetWorkflowKind: TechnicalPlanWorkflowKind, navigateBackOnCancel: boolean) => {
    setWorkflowSwitchRequest({
      from: state.workflowKind,
      to: targetWorkflowKind,
      navigateBackOnCancel,
    });
    return new Promise<boolean>((resolve) => {
      workflowSwitchResolverRef.current = resolve;
    });
  }, [state.workflowKind]);

  const confirmSortLeaveOnly = useCallback(async () => {
    const guard = sortGuardRef.current;
    if (!guard?.hasUnsavedSort()) {
      return true;
    }

    setSortLeaveDialogOpen(true);
    return new Promise<boolean>((resolve) => {
      sortLeaveResolverRef.current = resolve;
    });
  }, []);

  const confirmPendingSortLeave = useCallback(async (nextSection?: string) => {
    const targetWorkflowKind = workflowKindFromSection(nextSection);
    if (!targetWorkflowKind || targetWorkflowKind === state.workflowKind) {
      return confirmSortLeaveOnly();
    }

    if (hasRunningTechnicalPlanTask(state)) {
      showToast('当前有技术方案任务正在运行，请等待任务结束后再切换模式', 'info');
      return false;
    }

    const sortAllowed = await confirmSortLeaveOnly();
    if (!sortAllowed) {
      return false;
    }

    if (hasWorkflowSpecificProgress(state)) {
      return openWorkflowSwitchDialog(targetWorkflowKind, false);
    }

    return executeWorkflowSwitch(targetWorkflowKind);
  }, [confirmSortLeaveOnly, executeWorkflowSwitch, openWorkflowSwitchDialog, showToast, state]);

  const continueSorting = () => {
    resolveSortLeave(false);
  };

  const discardSortAndLeave = () => {
    sortGuardRef.current?.discardSort();
    resolveSortLeave(true);
  };

  const saveSortAndLeave = async () => {
    const guard = sortGuardRef.current;
    if (!guard) {
      resolveSortLeave(true);
      return;
    }

    try {
      setSavingSortBeforeLeave(true);
      await guard.saveSort();
      resolveSortLeave(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存排序失败', 'error');
    } finally {
      setSavingSortBeforeLeave(false);
    }
  };

  const cancelWorkflowSwitch = () => {
    resolveWorkflowSwitch(false);
  };

  const confirmWorkflowSwitch = async () => {
    if (!workflowSwitchRequest) {
      return;
    }

    const switched = await executeWorkflowSwitch(workflowSwitchRequest.to);
    if (switched) {
      resolveWorkflowSwitch(true);
    }
  };

  useEffect(() => {
    if (!hydrated || state.workflowKind === workflowKind) return;
    if (skippedWorkflowSwitchPromptRef.current === workflowKind) return;
    if (lastExecutedWorkflowSwitchRef.current === state.workflowKind) return;
    if (workflowSwitchRequest || switchingWorkflow) return;

    const run = async () => {
      if (hasRunningTechnicalPlanTask(state)) {
        showToast('当前有技术方案任务正在运行，请等待任务结束后再切换模式', 'info');
        onSectionChange?.(state.workflowKind);
        return;
      }

      if (hasWorkflowSpecificProgress(state)) {
        await openWorkflowSwitchDialog(workflowKind, true);
        return;
      }

      const switched = await executeWorkflowSwitch(workflowKind);
      if (!switched) {
        onSectionChange?.(state.workflowKind);
      }
    };

    void run();
  }, [executeWorkflowSwitch, hydrated, onSectionChange, openWorkflowSwitchDialog, showToast, state, switchingWorkflow, workflowKind, workflowSwitchRequest]);

  useEffect(() => {
    if (state.workflowKind === workflowKind) {
      skippedWorkflowSwitchPromptRef.current = null;
      lastExecutedWorkflowSwitchRef.current = null;
    }
  }, [state.workflowKind, workflowKind]);

  useEffect(() => {
    let cancelled = false;
    window.yibiao?.config.load().then((cfg) => {
      if (!cancelled && cfg?.export_format) {
        setExportFormat(cfg.export_format);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!registerLeaveGuard) return;
    const guard = Object.assign(confirmPendingSortLeave, {
      hasPendingChanges: () => Boolean(sortGuardRef.current?.hasUnsavedSort()) || hasRunningTechnicalPlanTask(state),
    });
    registerLeaveGuard(guard);
    return () => registerLeaveGuard(null);
  }, [confirmPendingSortLeave, registerLeaveGuard, state]);

  const switchStep = async (step: TechnicalPlanStep, options?: { replace?: boolean }) => {
    if (step === state.step) {
      return;
    }
    const allowed = await confirmPendingSortLeave();
    if (!allowed) {
      return;
    }

    setState((prev) => ({ ...prev, step }));
    onStepChange?.(step, options);
    window.yibiao?.technicalPlan.updateStep(step).catch((error) => {
      showToast(error instanceof Error ? error.message : '保存技术方案步骤失败', 'error');
    });
  };

  // URL ↔ 工作流步骤双向同步（深链刷新 / 浏览器前进后退恢复原步骤）。
  // 优先让有效 urlStep 驱动 state，避免首次 hydrate 时用缓存步骤覆盖深链。
  const validStep = urlStep && (steps as string[]).includes(urlStep) ? (urlStep as TechnicalPlanStep) : null;
  useEffect(() => {
    if (!hydrated || !validStep || validStep === state.step) return;
    void switchStep(validStep, { replace: true });
    // 只响应 URL 步骤变化（深链/前进后退），不随本地 state.step 重跑：
    // 点击步骤时 URL 经过 useBlocker 异步更新，旧 validStep 不能把刚切换的 state 又切回去。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, validStep]);

  useEffect(() => {
    if (!hydrated || !onStepChange || (validStep && validStep !== state.step)) return;
    onStepChange(state.step, { replace: true });
  }, [hydrated, onStepChange, validStep, state.step]);

  const goToOffset = async (offset: number) => {
    const nextStep = steps[activeIndex + offset];
    if (nextStep) {
      if (offset > 0 && state.step === 'global-facts' && nextStep === 'content-edit') {
        const promptStatus = subjectIdentityPromptKey
          ? window.localStorage.getItem(subjectIdentityPromptKey)
          : null;
        if (shouldBlockSubjectIdentityBeforeNext(promptStatus === 'confirmed' || promptStatus === 'dismissed' ? promptStatus : null)) {
          setSubjectIdentityOpenSignal((value) => value + 1);
          showToast('请先确认投标主体与代称替换，再进入正文生成', 'info');
          return;
        }
      }
      await switchStep(nextStep);
    }
  };

  useEffect(() => {
    if (!window.yibiao?.tasks) {
      return;
    }

    const unsubscribe = window.yibiao.tasks.onTaskEvent<typeof state>((event) => {
      const taskType = (event.task as { type?: string } | undefined)?.type;
      const latestTask = trimTaskLogs(event.task as BackgroundTaskState | undefined);
      const technicalPlan = event.technicalPlanPatch || event.technicalPlan;

      if (!technicalPlan) {
        return;
      }

      setState((prev) => {
        if (taskType === 'bid-section-extraction') {
          return {
            ...prev,
            bidSectionExtractionTask: trimTaskLogs(technicalPlan.bidSectionExtractionTask) || latestTask,
            bidSectionMode: technicalPlan.bidSectionMode ?? prev.bidSectionMode,
            bidSectionAutoEnabled: technicalPlan.bidSectionAutoEnabled ?? prev.bidSectionAutoEnabled,
            bidSectionAutoMode: hasOwnField(technicalPlan, 'bidSectionAutoMode') ? (technicalPlan.bidSectionAutoMode ?? null) : prev.bidSectionAutoMode,
            bidSections: Array.isArray(technicalPlan.bidSections) ? technicalPlan.bidSections : prev.bidSections,
            bidSectionExtractionStatus: technicalPlan.bidSectionExtractionStatus ?? prev.bidSectionExtractionStatus,
            bidSectionExtractionError: technicalPlan.bidSectionExtractionError ?? prev.bidSectionExtractionError,
            tenderFile: technicalPlan.tenderFile ?? prev.tenderFile,
            bidAnalysisTask: hasOwnField(technicalPlan, 'bidAnalysisTask') ? trimTaskLogs(technicalPlan.bidAnalysisTask) : prev.bidAnalysisTask,
            bidAnalysisTasks: hasOwnField(technicalPlan, 'bidAnalysisTasks') ? (technicalPlan.bidAnalysisTasks || {}) : prev.bidAnalysisTasks,
            bidAnalysisProgress: technicalPlan.bidAnalysisProgress ?? prev.bidAnalysisProgress,
            projectOverview: technicalPlan.projectOverview ?? prev.projectOverview,
            techRequirements: technicalPlan.techRequirements ?? prev.techRequirements,
            outlineData: hasOwnField(technicalPlan, 'outlineData') ? (technicalPlan.outlineData || null) : prev.outlineData,
            outlineGenerationTask: hasOwnField(technicalPlan, 'outlineGenerationTask') ? trimTaskLogs(technicalPlan.outlineGenerationTask) : prev.outlineGenerationTask,
            referenceKnowledgeDocumentIds: Array.isArray(technicalPlan.referenceKnowledgeDocumentIds) ? technicalPlan.referenceKnowledgeDocumentIds : prev.referenceKnowledgeDocumentIds,
            globalFactsTask: hasOwnField(technicalPlan, 'globalFactsTask') ? trimTaskLogs(technicalPlan.globalFactsTask) : prev.globalFactsTask,
            globalFacts: hasOwnField(technicalPlan, 'globalFacts') ? (technicalPlan.globalFacts || []) : prev.globalFacts,
            contentGenerationTask: hasOwnField(technicalPlan, 'contentGenerationTask') ? trimTaskLogs(technicalPlan.contentGenerationTask) : prev.contentGenerationTask,
            contentGenerationOptions: hasOwnField(technicalPlan, 'contentGenerationOptions') ? technicalPlan.contentGenerationOptions : prev.contentGenerationOptions,
            contentGenerationSections: hasOwnField(technicalPlan, 'contentGenerationSections') ? (technicalPlan.contentGenerationSections || {}) : prev.contentGenerationSections,
            contentGenerationPlans: hasOwnField(technicalPlan, 'contentGenerationPlans') ? (technicalPlan.contentGenerationPlans || {}) : prev.contentGenerationPlans,
            contentIllustrationPlan: hasOwnField(technicalPlan, 'contentIllustrationPlan') ? technicalPlan.contentIllustrationPlan : prev.contentIllustrationPlan,
            contentGenerationRuntime: hasOwnField(technicalPlan, 'contentGenerationRuntime') ? technicalPlan.contentGenerationRuntime : prev.contentGenerationRuntime,
            darkBidMode: hasOwnField(technicalPlan, 'darkBidMode') ? (technicalPlan.darkBidMode ?? null) : prev.darkBidMode,
            darkBidSourceHash: hasOwnField(technicalPlan, 'darkBidSourceHash') ? (technicalPlan.darkBidSourceHash ?? null) : prev.darkBidSourceHash,
          };
        }

        if (taskType === 'bid-analysis') {
          const outlineDataReset = hasOwnField(technicalPlan, 'outlineData') && technicalPlan.outlineData === null;
          return {
            ...prev,
            bidAnalysisTask: trimTaskLogs(technicalPlan.bidAnalysisTask) || latestTask,
            bidAnalysisMode: technicalPlan.bidAnalysisMode ?? prev.bidAnalysisMode,
            bidAnalysisSelectedTaskIds: Array.isArray(technicalPlan.bidAnalysisSelectedTaskIds)
              ? technicalPlan.bidAnalysisSelectedTaskIds
              : prev.bidAnalysisSelectedTaskIds,
            bidAnalysisTasks: {
              ...prev.bidAnalysisTasks,
              ...(technicalPlan.bidAnalysisTasks || {}),
              ...(event.bidItem ? { [event.bidItem.id]: event.bidItem } : {}),
            },
            bidAnalysisProgress: technicalPlan.bidAnalysisProgress ?? prev.bidAnalysisProgress,
            projectOverview: technicalPlan.projectOverview ?? prev.projectOverview,
            techRequirements: technicalPlan.techRequirements ?? prev.techRequirements,
            outlineGenerationTask: outlineDataReset ? undefined : prev.outlineGenerationTask,
            globalFactsTask: outlineDataReset ? undefined : prev.globalFactsTask,
            globalFacts: outlineDataReset ? [] : prev.globalFacts,
            contentGenerationTask: outlineDataReset ? undefined : prev.contentGenerationTask,
            contentGenerationOptions: outlineDataReset ? undefined : prev.contentGenerationOptions,
            contentGenerationSections: outlineDataReset ? {} : prev.contentGenerationSections,
            contentGenerationPlans: outlineDataReset ? {} : prev.contentGenerationPlans,
            contentIllustrationPlan: outlineDataReset ? undefined : prev.contentIllustrationPlan,
            contentGenerationRuntime: outlineDataReset ? undefined : prev.contentGenerationRuntime,
            outlineData: hasOwnField(technicalPlan, 'outlineData') ? (technicalPlan.outlineData || null) : prev.outlineData,
            darkBidMode: hasOwnField(technicalPlan, 'darkBidMode') ? (technicalPlan.darkBidMode ?? null) : prev.darkBidMode,
            darkBidSourceHash: hasOwnField(technicalPlan, 'darkBidSourceHash') ? (technicalPlan.darkBidSourceHash ?? null) : prev.darkBidSourceHash,
          };
        }

        if (taskType === 'outline-generation') {
          const hasOutlineData = hasOwnField(technicalPlan, 'outlineData');
          const nextOutlineData = hasOutlineData ? (technicalPlan.outlineData || null) : prev.outlineData;
          const outlineDataChanged = nextOutlineData !== prev.outlineData;

          return {
            ...prev,
            outlineGenerationTask: trimTaskLogs(technicalPlan.outlineGenerationTask) || latestTask,
            outlineMode: technicalPlan.outlineMode ?? prev.outlineMode,
            outlineExpansionMode: technicalPlan.outlineExpansionMode ?? prev.outlineExpansionMode,
            mirrorProcurementEnabled: technicalPlan.mirrorProcurementEnabled !== false,
            referenceKnowledgeDocumentIds: Array.isArray(technicalPlan.referenceKnowledgeDocumentIds)
              ? technicalPlan.referenceKnowledgeDocumentIds
              : prev.referenceKnowledgeDocumentIds,
            outlineData: nextOutlineData,
            globalFactsTask: hasOwnField(technicalPlan, 'globalFactsTask') ? trimTaskLogs(technicalPlan.globalFactsTask) : prev.globalFactsTask,
            globalFacts: hasOwnField(technicalPlan, 'globalFacts') ? (technicalPlan.globalFacts || []) : prev.globalFacts,
            contentGenerationTask: hasOwnField(technicalPlan, 'contentGenerationTask') ? trimTaskLogs(technicalPlan.contentGenerationTask) : (outlineDataChanged ? undefined : prev.contentGenerationTask),
            contentGenerationSections: hasOwnField(technicalPlan, 'contentGenerationSections') ? (technicalPlan.contentGenerationSections || {}) : (outlineDataChanged ? {} : prev.contentGenerationSections),
            contentGenerationPlans: hasOwnField(technicalPlan, 'contentGenerationPlans') ? (technicalPlan.contentGenerationPlans || {}) : (outlineDataChanged ? {} : prev.contentGenerationPlans),
            contentIllustrationPlan: hasOwnField(technicalPlan, 'contentIllustrationPlan') ? technicalPlan.contentIllustrationPlan : (outlineDataChanged ? undefined : prev.contentIllustrationPlan),
            contentGenerationRuntime: hasOwnField(technicalPlan, 'contentGenerationRuntime') ? technicalPlan.contentGenerationRuntime : (outlineDataChanged ? undefined : prev.contentGenerationRuntime),
          };
        }

        if (taskType === 'outline-node-classification') {
          return {
            ...prev,
            outlineNodeClassificationTask: trimTaskLogs(technicalPlan.outlineNodeClassificationTask) || latestTask,
            outlineData: hasOwnField(technicalPlan, 'outlineData') ? (technicalPlan.outlineData || null) : prev.outlineData,
            outlineGenerationTask: hasOwnField(technicalPlan, 'outlineGenerationTask')
              ? trimTaskLogs(technicalPlan.outlineGenerationTask)
              : prev.outlineGenerationTask,
          };
        }

        if (taskType === 'global-facts-generation') {
          const hasGlobalFacts = hasOwnField(technicalPlan, 'globalFacts');
          const globalFactsChanged = hasGlobalFacts && technicalPlan.globalFacts !== prev.globalFacts;
          return {
            ...prev,
            globalFactsTask: trimTaskLogs(technicalPlan.globalFactsTask) || latestTask,
            globalFacts: hasGlobalFacts ? (technicalPlan.globalFacts || []) : prev.globalFacts,
            contentGenerationTask: globalFactsChanged ? undefined : prev.contentGenerationTask,
            contentGenerationSections: globalFactsChanged ? {} : prev.contentGenerationSections,
            contentGenerationPlans: globalFactsChanged ? {} : prev.contentGenerationPlans,
            contentIllustrationPlan: globalFactsChanged ? undefined : prev.contentIllustrationPlan,
            contentGenerationRuntime: globalFactsChanged ? undefined : prev.contentGenerationRuntime,
          };
        }

        if (taskType === 'content-generation') {
          const hasPatchOutlineData = hasOwnField(technicalPlan, 'outlineData') || hasOwnField(event, 'outlineData');
          const patchOutlineData = hasOwnField(technicalPlan, 'outlineData') ? technicalPlan.outlineData : event.outlineData;
          const contentSection = event.contentSection;
          const nextSections = hasOwnField(technicalPlan, 'contentGenerationSections')
            ? (technicalPlan.contentGenerationSections || {})
            : contentSection
              ? { ...prev.contentGenerationSections, [contentSection.id]: contentSection }
              : prev.contentGenerationSections;
          const nextOutlineData = hasPatchOutlineData
            ? (patchOutlineData || null)
            : contentSection?.content !== undefined && prev.outlineData
              ? { ...prev.outlineData, outline: updateOutlineItemContent(prev.outlineData.outline, contentSection.id, contentSection.content) }
              : prev.outlineData;
          return {
            ...prev,
            contentGenerationTask: latestTask || trimTaskLogs(technicalPlan.contentGenerationTask),
            outlineMode: technicalPlan.outlineMode ?? prev.outlineMode,
            referenceKnowledgeDocumentIds: Array.isArray(technicalPlan.referenceKnowledgeDocumentIds)
              ? technicalPlan.referenceKnowledgeDocumentIds
              : prev.referenceKnowledgeDocumentIds,
            contentGenerationSections: nextSections,
            contentGenerationPlans: hasOwnField(technicalPlan, 'contentGenerationPlans') ? (technicalPlan.contentGenerationPlans || {}) : prev.contentGenerationPlans,
            contentIllustrationPlan: hasOwnField(technicalPlan, 'contentIllustrationPlan') ? technicalPlan.contentIllustrationPlan : prev.contentIllustrationPlan,
            contentGenerationRuntime: hasOwnField(technicalPlan, 'contentGenerationRuntime') ? technicalPlan.contentGenerationRuntime : prev.contentGenerationRuntime,
            outlineData: nextOutlineData,
          };
        }

        if (taskType === 'bid-document-adjustment') {
          return {
            ...prev,
            bidDocumentAdjustmentTask: latestTask || trimTaskLogs(technicalPlan.bidDocumentAdjustmentTask),
            documentAdjustmentEnabled: hasOwnField(technicalPlan, 'documentAdjustmentEnabled')
              ? Boolean(technicalPlan.documentAdjustmentEnabled)
              : prev.documentAdjustmentEnabled,
            outlineData: hasOwnField(technicalPlan, 'outlineData') ? (technicalPlan.outlineData || null) : prev.outlineData,
            contentGenerationSections: hasOwnField(technicalPlan, 'contentGenerationSections')
              ? (technicalPlan.contentGenerationSections || {})
              : prev.contentGenerationSections,
            contentGenerationPlans: hasOwnField(technicalPlan, 'contentGenerationPlans')
              ? (technicalPlan.contentGenerationPlans || {})
              : prev.contentGenerationPlans,
            contentIllustrationPlan: hasOwnField(technicalPlan, 'contentIllustrationPlan')
              ? technicalPlan.contentIllustrationPlan
              : prev.contentIllustrationPlan,
            contentGenerationRuntime: hasOwnField(technicalPlan, 'contentGenerationRuntime')
              ? technicalPlan.contentGenerationRuntime
              : prev.contentGenerationRuntime,
            contentGenerationTask: hasOwnField(technicalPlan, 'contentGenerationTask')
              ? trimTaskLogs(technicalPlan.contentGenerationTask)
              : prev.contentGenerationTask,
          };
        }

        const sideTaskField = taskType ? SIDE_TASK_FIELD_BY_TYPE[taskType] : undefined;
        if (sideTaskField) {
          const patched = trimTaskLogs((technicalPlan as Record<string, unknown>)[sideTaskField] as BackgroundTaskState | undefined);
          return {
            ...prev,
            [sideTaskField]: patched || latestTask || prev[sideTaskField],
          };
        }

        return prev;
      });
    });
    window.yibiao.tasks.getActiveTasks().catch((error) => {
      console.warn('获取后台任务状态失败', error);
    });

    return unsubscribe;
  }, [setState]);

  // SSE 断线或遗漏章节完成事件时，轮询持久状态刷新正文计数与章节内容。
  useEffect(() => {
    if (!isContentGenerating || !window.yibiao?.technicalPlan.loadState) return undefined;
    let active = true;

    const refreshContentState = async () => {
      try {
        const next = await window.yibiao?.technicalPlan.loadState();
        const nextTask = next?.contentGenerationTask;
        if (!active || !next || !nextTask) return;

        setState((prev) => {
          const currentTask = prev.contentGenerationTask;
          if (!currentTask || currentTask.task_id !== nextTask.task_id) return prev;

          const currentUpdatedAt = Date.parse(currentTask.updated_at || '');
          const nextUpdatedAt = Date.parse(nextTask.updated_at || '');
          if (Number.isFinite(currentUpdatedAt) && Number.isFinite(nextUpdatedAt) && nextUpdatedAt < currentUpdatedAt) {
            return prev;
          }

          return {
            ...prev,
            contentGenerationTask: trimTaskLogs(nextTask),
            contentGenerationSections: next.contentGenerationSections || {},
            contentGenerationPlans: next.contentGenerationPlans || {},
            contentIllustrationPlan: next.contentIllustrationPlan,
            contentGenerationRuntime: next.contentGenerationRuntime,
            outlineData: next.outlineData,
          };
        });
      } catch {
        // SSE 仍是主通道，轮询失败时等待下一次回读。
      }
    };

    void refreshContentState();
    const timer = window.setInterval(() => { void refreshContentState(); }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isContentGenerating, setState]);

  useEffect(() => {
    if (!hasOtherTaskRunning || !window.yibiao?.technicalPlan.loadState) return undefined;
    let active = true;
    let refreshing = false;

    const refreshTaskStates = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const next = await window.yibiao?.technicalPlan.loadState();
        if (!active || !next) return;

        setState((current) => {
          const patch: Partial<TechnicalPlanState> = {};
          for (const field of TASK_STATE_FIELDS) {
            if (field === 'contentGenerationTask') continue;
            const currentTask = current[field] as BackgroundTaskState | undefined;
            const nextTask = next[field] as BackgroundTaskState | undefined;
            if (!currentTask || !nextTask || currentTask.task_id !== nextTask.task_id) continue;
            const currentUpdatedAt = Date.parse(currentTask.updated_at || '');
            const nextUpdatedAt = Date.parse(nextTask.updated_at || '');
            if (Number.isFinite(currentUpdatedAt) && Number.isFinite(nextUpdatedAt) && nextUpdatedAt < currentUpdatedAt) continue;
            (patch as Record<string, unknown>)[field] = trimTaskLogs(nextTask);
          }
          return Object.keys(patch).length ? { ...current, ...patch } : current;
        });
      } catch {
        // SSE remains the primary channel. A later poll retries the persisted state read.
      } finally {
        refreshing = false;
      }
    };

    void refreshTaskStates();
    const timer = window.setInterval(() => { void refreshTaskStates(); }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [hasOtherTaskRunning, setState]);

  // P0-2/P0-4：任务成功态到达后，统一回读完整状态（目录/全局事实/商务表格已落盘）。
  useEffect(() => {
    const completed = SIDE_TASK_STATE_REFRESH_FIELDS
      .map((field) => state[field] as BackgroundTaskState | undefined)
      .filter((task): task is BackgroundTaskState => task?.status === 'success' && Boolean(task.task_id) && !refreshedSideTaskIdsRef.current.has(task.task_id));
    if (!completed.length) return;
    for (const task of completed) refreshedSideTaskIdsRef.current.add(task.task_id);
    window.yibiao?.technicalPlan.loadState().then((nextState) => {
      if (nextState) setState((prev) => ({ ...prev, ...nextState }));
    }).catch((error) => {
      console.warn('刷新技术方案状态失败', error);
    });
  }, [
    state,
    setState,
  ]);

  useEffect(() => {
    if (state.step !== 'document-analysis') {
      return;
    }
    if (!state.tenderFile) {
      setTenderMarkdown('');
      return;
    }
    let mounted = true;
    window.yibiao?.technicalPlan.readTenderMarkdown().then((markdown) => {
      if (mounted) setTenderMarkdown(markdown || '');
    }).catch((error) => {
      if (mounted) showToast(error instanceof Error ? error.message : '读取招标文件 Markdown 失败', 'error');
    });
    return () => {
      mounted = false;
    };
  }, [showToast, state.step, state.tenderFile]);

  useEffect(() => {
    if (state.step !== 'document-analysis' || !requiresOriginalPlan) {
      setOriginalPlanMarkdown('');
      return;
    }
    if (!state.originalPlanFile) {
      setOriginalPlanMarkdown('');
      return;
    }
    let mounted = true;
    window.yibiao?.technicalPlan.readOriginalPlanMarkdown().then((markdown) => {
      if (mounted) setOriginalPlanMarkdown(markdown || '');
    }).catch((error) => {
      if (mounted) showToast(error instanceof Error ? error.message : '读取原方案 Markdown 失败', 'error');
    });
    return () => {
      mounted = false;
    };
  }, [requiresOriginalPlan, showToast, state.originalPlanFile, state.step]);

  const loadExportTemplates = useCallback(async () => {
    setExportTemplatesLoading(true);
    try {
      const templates = await window.yibiao?.templates.list();
      const nextTemplates = templates || [];
      setExportTemplates(nextTemplates);
      setSelectedExportTemplateId((prev) => nextTemplates.some((template) => template.template_id === prev) ? prev : nextTemplates[0]?.template_id || '');
    } catch (error) {
      setExportTemplates([]);
      setSelectedExportTemplateId('');
      showToast(error instanceof Error ? error.message : '读取导出模板失败', 'error');
    } finally {
      setExportTemplatesLoading(false);
    }
  }, [showToast]);

  const openExportTemplateDialog = async () => {
    if (!state.outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }

    setExportTemplateDialogOpen(true);
    setExportTemplateSearch('');
    await loadExportTemplates();
  };

  const runExportWord = async (latestExportFormat: ExportFormatConfig) => {
    if (!state.outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }

    const requestId = `export-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const mermaidCount = countOutlineMermaidDiagrams(state.outlineData.outline);
    let unsubscribe: (() => void) | undefined;

    try {
      setExportProgress({
        open: true,
        running: true,
        progress: 2,
        message: mermaidCount
          ? `检测到 ${mermaidCount} 张 Mermaid 图，导出时会转换为 Word 图片，可能需要稍等。`
          : '正在准备导出 Word。',
        warnings: [],
        mermaidCount,
      });

      unsubscribe = window.yibiao?.export.onWordExportProgress((event: WordExportProgressEvent) => {
        if (event.requestId && event.requestId !== requestId) {
          return;
        }

        setExportProgress((prev) => ({
          ...prev,
          open: true,
          running: event.phase === 'running',
          progress: event.progress,
          message: event.message,
          warnings: event.warnings || prev.warnings,
          error: event.phase === 'error' ? event.message : undefined,
        }));
      });

      const result = await window.yibiao?.export.exportWord({
        requestId,
        project_name: state.outlineData.project_name,
        outline: state.outlineData.outline,
        export_format: latestExportFormat,
      });
      if (result?.canceled) {
        setExportProgress(initialExportProgress);
        showToast('已取消导出', 'info');
        return;
      }
      setExportProgress((prev) => ({
        ...prev,
        open: true,
        running: false,
        progress: 100,
        message: result?.message || 'Word 已导出，请打开文档核对图片、表格和版式。',
        warnings: result?.warnings || prev.warnings,
        filePath: result?.path,
      }));
      if (workflowKind === 'technical-plan') {
        void responseDeviationApi.availability().then(setResponseDeviationAvailability).catch(() => undefined);
      }
      showToast(result?.message || 'Word 已导出', result?.warnings?.length ? 'info' : 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '导出 Word 失败';
      setExportProgress((prev) => ({
        ...prev,
        open: true,
        running: false,
        progress: 100,
        message,
        error: message,
      }));
      showToast(message, 'error');
    } finally {
      unsubscribe?.();
    }
  };

  const handleOpenExportedFile = async () => {
    if (!exportProgress.filePath) return;

    try {
      await window.yibiao?.export.openFile(exportProgress.filePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : '打开文件失败';
      showToast(message, 'error');
    }
  };

  const enterResponseDeviationWorkbench = () => {
    if (!projectId || !responseDeviationAvailability || !onSectionChange) return;
    writeResponseDeviationIntent({
      projectId,
      tenderHash: responseDeviationAvailability.tenderHash,
      selectedSectionId: responseDeviationAvailability.selectedSectionId,
    });
    setExportProgress(initialExportProgress);
    onSectionChange('response-deviation-table');
  };

  const confirmExportTemplate = async () => {
    if (!selectedExportTemplate) {
      showToast('请先选择导出模板', 'info');
      return;
    }

    setExportTemplateDialogOpen(false);
    await runExportWord(selectedExportTemplate.config);
  };

  const createExportTemplate = () => {
    if (!onSectionChange) {
      showToast('请从左侧菜单进入模板设置新建模板', 'info');
      return;
    }

    setExportTemplateDialogOpen(false);
    onSectionChange('new-template');
  };

  const saveChapterContent = async (item: OutlineItem, content: string) => {
    if (!state.outlineData?.outline?.length) {
      throw new Error('当前没有可保存的目录');
    }

    const updatedOutlineData = {
      ...state.outlineData,
      outline: updateOutlineItemContent(state.outlineData.outline, item.id, content),
    };
    const updatedSections = {
      ...state.contentGenerationSections,
      [item.id]: {
        id: item.id,
        title: item.title || '未命名章节',
        status: content.trim() ? 'success' as const : 'idle' as const,
        content,
        updated_at: new Date().toISOString(),
      },
    };

    setState((prev) => ({
      ...prev,
      outlineData: updatedOutlineData,
      contentGenerationSections: updatedSections,
    }));
    const saved = await window.yibiao?.technicalPlan.saveChapterContent({ nodeId: item.id, content });
    if (saved) setState((prev) => ({ ...prev, ...saved }));
  };

  // 重置正文阶段：停止/清空正文与调整任务并恢复手动修改模式（目录、全局事实、配置保留）。
  const resetContentStage = async () => {
    const result = await window.yibiao?.tasks.resetContentGeneration?.() as { success?: boolean; message?: string; state?: Partial<TechnicalPlanState> } | undefined;
    if (result && typeof result === 'object' && result.state) {
      setState((prev) => ({ ...prev, ...result.state }));
    } else {
      const next = await window.yibiao?.technicalPlan.loadState();
      if (next) setState((prev) => ({ ...prev, ...next }));
    }
    showToast(result?.message || '正文阶段已重置', 'success');
  };

  const resetTechnicalPlan = async () => {
    if (!(await confirm({
      title: '重置技术方案',
      description: '会清空整个技术方案编写进度，是否确认？',
      confirmText: '确认重置',
      danger: true,
    }))) return;

    try {
      const result = await window.yibiao?.technicalPlan.clear();
      setState(result?.state || { ...resetState, workflowKind });
      setTenderMarkdown('');
      setOriginalPlanMarkdown('');
      showToast(result?.message || '技术方案已重置', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重置技术方案失败', 'error');
    }
  };

  const saveContentGenerationOptions = async (contentGenerationOptions: ContentGenerationOptions) => {
    const saved = await window.yibiao?.technicalPlan.saveContentGenerationOptions(contentGenerationOptions);
    setState((prev) => ({ ...prev, ...(saved || {}), contentGenerationOptions }));
  };

  const saveGlobalFacts = async (globalFacts: GlobalFactGroupState[]) => {
    const saved = await window.yibiao?.technicalPlan.saveGlobalFacts(globalFacts);
    setState((prev) => ({ ...prev, ...(saved || {}), globalFacts }));
  };

  const saveOutline = async (request: SaveOutlineRequest) => {
    const saved = await window.yibiao?.technicalPlan.saveOutline(request);
    setState((prev) => ({ ...prev, ...(saved || {}), outlineData: saved?.outlineData || request.outlineData }));
  };

  const generatedContentCount = state.outlineData?.outline
    ? collectLeafItems(state.outlineData.outline).filter((item) => item.content?.trim()).length
    : 0;
  const workflowSwitchClearText = workflowSwitchRequest?.to === 'technical-plan'
    ? '原方案、目录、全局事实、正文和生成进度'
    : '目录、全局事实、正文和生成进度';

  const navigationActions = state.step === 'content-edit' || state.step === 'expand'
    ? [
      {
        id: 'previous-step',
        label: '上一步',
        icon: <ToolbarArrowLeftIcon />,
        disabled: activeIndex <= 0,
        tooltip: activeIndex <= 0 ? '当前已经是第一步' : `返回${stepLabels[steps[activeIndex - 1]]}`,
        onClick: () => { void goToOffset(-1); },
      },
      {
        id: 'export-word',
        label: isExporting ? '导出中...' : '导出 Word',
        icon: <ToolbarDocumentIcon />,
        variant: 'primary' as const,
        disabled: isContentGenerating || isExporting || !state.outlineData,
        tooltip: isContentGenerating ? '正文生成或暂停处理中，完成暂停后再导出' : isExporting ? 'Word 正在导出，请稍候' : isContentPaused ? '正文生成已暂停，可导出当前已完成内容' : generatedContentCount ? '导出当前技术方案正文' : '可导出空目录文档，建议先生成正文',
        onClick: () => { void openExportTemplateDialog(); },
      },
    ]
    : [
      {
        id: 'previous-step',
        label: '上一步',
        icon: <ToolbarArrowLeftIcon />,
        disabled: activeIndex <= 0,
        tooltip: activeIndex <= 0 ? '当前已经是第一步' : `返回${stepLabels[steps[activeIndex - 1]]}`,
        onClick: () => { void goToOffset(-1); },
      },
      {
        id: 'next-step',
        label: '下一步',
        icon: <ToolbarArrowRightIcon />,
        variant: 'primary' as const,
        disabled: isNextDisabled,
        tooltip: nextTooltip,
        onClick: () => { void goToOffset(1); },
      },
    ];

  const toolbarGroups = [
    {
      id: 'technical-plan-reset',
      actions: [
        {
          id: 'reset',
          label: '重置',
          variant: 'danger' as const,
          tooltip: '清空当前技术方案流程',
          onClick: resetTechnicalPlan,
        },
        {
          id: 'home',
          label: '首页',
          variant: state.step === 'document-analysis' ? 'primary' as const : 'secondary' as const,
          tooltip: '回到选择标书',
          onClick: () => { void switchStep('document-analysis'); },
        },
      ],
    },
    {
      id: 'technical-plan-navigation',
      actions: navigationActions,
    },
  ];

  const stepperItems: StepperProps['steps'] = steps
    .filter((step) => workflowKind === 'existing-plan-expansion' || step !== 'expand')
    .map((step) => ({
      id: step,
      label: stepLabels[step],
      status: steps.indexOf(step) < activeIndex ? 'completed' : step === state.step ? 'current' : 'locked',
    }));

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col gap-[18px] overflow-hidden">
      <Stepper
        steps={stepperItems}
        activeId={state.step}
        onSelect={(step) => { void switchStep(step as TechnicalPlanStep); }}
        className="shrink-0 rounded-lg border border-line"
        ariaLabel="技术方案流程步骤"
      />
      {state.step === 'document-analysis' && (
        <DocumentAnalysisPage
          workflowKind={workflowKind}
          tenderFile={state.tenderFile}
          tenderFiles={state.tenderFiles || []}
          tenderMarkdown={tenderMarkdown}
          originalPlanFile={state.originalPlanFile}
          originalPlanMarkdown={originalPlanMarkdown}
          pricedBoqFile={state.pricedBoqFile}
          hasGeneratedOutline={Boolean(state.outlineData?.outline?.length)}
          onFileImported={(nextState, markdown) => {
            setState((prev) => ({ ...prev, ...nextState }));
            setTenderMarkdown(markdown);
          }}
          onOriginalPlanImported={(nextState, markdown) => {
            setState((prev) => ({ ...prev, ...nextState }));
            setOriginalPlanMarkdown(markdown);
          }}
          onDocumentsUpdated={(nextState, markdown) => {
            setState((prev) => ({ ...prev, ...nextState }));
            if (markdown?.tender !== undefined) setTenderMarkdown(markdown.tender);
            if (markdown?.originalPlan !== undefined) setOriginalPlanMarkdown(markdown.originalPlan);
          }}
        />
      )}

      {state.step === 'bid-analysis' && (
        <BidAnalysisPage
          hasTenderFile={Boolean(state.tenderFile)}
          mode={state.bidAnalysisMode}
          selectedTaskIds={state.bidAnalysisSelectedTaskIds}
          bidSectionMode={state.bidSectionMode}
          bidSectionAutoEnabled={state.bidSectionAutoEnabled}
          bidSectionAutoMode={state.bidSectionAutoMode}
          bidSections={state.bidSections}
          bidSectionExtractionTask={state.bidSectionExtractionTask}
          bidSectionExtractionStatus={state.bidSectionExtractionStatus}
          bidSectionExtractionError={state.bidSectionExtractionError}
          selectedSectionTitle={state.tenderFile?.selectedSectionTitle}
          tasks={state.bidAnalysisTasks}
          task={state.bidAnalysisTask}
          progress={state.bidAnalysisProgress}
          darkBidMode={state.darkBidMode}
          hasGeneratedOutline={Boolean(state.outlineData?.outline?.length)}
          onProgressChange={(progress) => setState((prev) => ({ ...prev, bidAnalysisProgress: progress }))}
          onConfigSaved={(nextState) => setState((prev) => ({ ...prev, ...nextState }))}
        />
      )}
      {state.step === 'outline-generation' && (
        <OutlineEditPage
          workflowKind={workflowKind}
          projectOverview={state.projectOverview}
          techRequirements={state.techRequirements}
          outlineMode={state.outlineMode || 'aligned'}
          outlineExpansionMode={state.outlineExpansionMode || 'ai-complement'}
          mirrorProcurementEnabled={state.mirrorProcurementEnabled !== false}
          outlineWordControlOptions={state.outlineWordControlOptions}
          referenceKnowledgeDocumentIds={state.referenceKnowledgeDocumentIds}
          outlineData={state.outlineData}
          task={state.outlineGenerationTask}
          classificationTask={state.outlineNodeClassificationTask}
          bidTemplateExtractionTask={state.bidTemplateExtractionTask}
          bidTemplateRuleTablesTask={state.bidTemplateRuleTablesTask}
          bidTemplateAutoFillTask={state.bidTemplateAutoFillTask}
          businessTablesGenerationTask={state.businessTablesGenerationTask}
          outlineAdjustmentTask={state.outlineAdjustmentTask}
          contentTaskStatus={state.contentGenerationTask?.status}
          onOutlineConfigChange={({ referenceKnowledgeDocumentIds, outlineMode, outlineExpansionMode, mirrorProcurementEnabled, outlineWordControlOptions }) => {
            setState((prev) => ({ ...prev, outlineMode, outlineExpansionMode, mirrorProcurementEnabled, outlineWordControlOptions, referenceKnowledgeDocumentIds }));
            window.yibiao?.technicalPlan.saveOutlineConfig({ referenceKnowledgeDocumentIds, outlineMode, outlineExpansionMode, mirrorProcurementEnabled, outlineWordControlOptions }).then((saved) => {
              setState((prev) => ({ ...prev, ...saved }));
            }).catch((error) => {
              showToast(error instanceof Error ? error.message : '保存目录配置失败', 'error');
            });
          }}
          onOutlineSaved={saveOutline}
          onOutlineStatePatch={(patch) => setState((prev) => ({ ...prev, ...patch }))}
          onSortGuardChange={(guard) => {
            sortGuardRef.current = guard;
          }}
        />
      )}
      {state.step === 'global-facts' && (
        <GlobalFactsPage
          outlineData={state.outlineData}
          globalFacts={state.globalFacts}
          task={state.globalFactsTask}
          adjustmentTask={state.globalFactsAdjustmentTask}
          subjectReplacements={subjectReplacements}
          bidderName={bidderName}
          bidAnalysisBuyerName={bidAnalysisBuyerName}
          tenderMarkdown={tenderMarkdown}
          subjectIdentityPromptKey={subjectIdentityPromptKey}
          subjectIdentityOpenSignal={subjectIdentityOpenSignal}
          suppressSubjectIdentityPrompt={workflowKind !== state.workflowKind || Boolean(workflowSwitchRequest) || switchingWorkflow}
          onBidderNameChange={handleBidderNameChange}
          onSubjectReplacementsChange={handleSubjectReplacementsChange}
          onGlobalFactsSaved={saveGlobalFacts}
          onTaskStarted={(task) => setState((prev) => ({ ...prev, globalFactsTask: task }))}
          onAdjustmentTaskStarted={(task) => setState((prev) => ({ ...prev, globalFactsAdjustmentTask: task }))}
        />
      )}
      {state.step === 'content-edit' && (
        <ContentEditPage
          workflowKind={workflowKind}
          outlineData={state.outlineData}
          task={state.contentGenerationTask}
          adjustmentTask={state.bidDocumentAdjustmentTask}
          documentAdjustmentEnabled={state.documentAdjustmentEnabled}
          contentGenerationOptions={state.contentGenerationOptions}
          contentIllustrationPlan={state.contentIllustrationPlan}
          sections={state.contentGenerationSections}
          onContentGenerationOptionsChange={saveContentGenerationOptions}
          onContentSaved={saveChapterContent}
          onContentGenerationReset={resetContentStage}
          onAdjustmentStateChange={(next) => setState((prev) => ({ ...prev, ...next }))}
        />
      )}
      {state.step === 'expand' && (
        <ExistingPlanExpandPage
          workflowKind={workflowKind}
          state={state}
          bidAnalysisReady={bidAnalysisReady}
          globalFactsReady={globalFactsReady}
          exporting={isExporting}
          onOriginalPlanImported={(nextState, markdown) => {
            setState((prev) => ({ ...prev, ...nextState }));
            setOriginalPlanMarkdown(markdown);
          }}
          onStateMerged={(partial) => setState((prev) => ({ ...prev, ...partial }))}
          onContentSaved={saveChapterContent}
          onGoToStep={(step) => { void switchStep(step); }}
          onExport={() => { void openExportTemplateDialog(); }}
          onSwitchWorkflow={() => onSectionChange?.('existing-plan-expansion')}
        />
      )}

      <Dialog.Root open={sortLeaveDialogOpen} onOpenChange={(open) => !open && continueSorting()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[min(720px,calc(100vh-40px))] w-[min(560px,100%)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg focus:outline-none">
            <div className="grid shrink-0 gap-2 [&_h2]:m-0 [&_h2]:text-[22px] [&_h2]:font-semibold [&_h2]:tracking-[-0.02em] [&_h2]:text-ink [&_p]:m-0 [&_p]:leading-[1.7] [&_p]:text-ink-secondary">
              <span className="text-xs font-semibold uppercase tracking-[0.08em] text-brand">目录排序</span>
              <Dialog.Title>排序结果是否保存</Dialog.Title>
              <Dialog.Description>
                当前目录排序还没有保存。保存后会更新目录编号并保留已生成正文；不保存则丢弃本次排序草稿。
              </Dialog.Description>
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-2.5">
              <Button variant="secondary" size="lg" onClick={continueSorting} disabled={savingSortBeforeLeave}>继续排序</Button>
              <Button variant="secondary" size="lg" onClick={discardSortAndLeave} disabled={savingSortBeforeLeave}>不保存</Button>
              <Button variant="primary" size="lg" onClick={() => { void saveSortAndLeave(); }} disabled={savingSortBeforeLeave}>
                {savingSortBeforeLeave ? '正在保存...' : '保存排序'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={Boolean(workflowSwitchRequest)} onOpenChange={(open) => !open && !switchingWorkflow && cancelWorkflowSwitch()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[min(720px,calc(100vh-40px))] w-[min(620px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg focus:outline-none">
            <div className="grid shrink-0 gap-2 [&_h2]:m-0 [&_h2]:text-[22px] [&_h2]:font-semibold [&_h2]:tracking-[-0.02em] [&_h2]:text-ink [&_p]:m-0 [&_p]:leading-[1.7] [&_p]:text-ink-secondary">
              <span className="text-xs font-semibold uppercase tracking-[0.08em] text-brand">切换模式</span>
              <Dialog.Title>确认切换到{workflowSwitchRequest ? workflowLabel(workflowSwitchRequest.to) : '新模式'}</Dialog.Title>
              <Dialog.Description>
                {workflowSwitchRequest
                  ? `当前保存的进度是「${workflowLabel(workflowSwitchRequest.from)}」模式生成的。切换到「${workflowLabel(workflowSwitchRequest.to)}」会清空之前的已有进度。是否继续？`
                  : '切换模式会清空当前模式下的生成进度。'}
              </Dialog.Description>
            </div>
            <div className="grid gap-2 rounded-lg border border-line bg-surface-subtle px-4 py-3.5 text-[13px] leading-[1.7] text-ink-secondary [&>span:first-child]:text-[var(--status-success)] [&>span:last-child]:text-[var(--status-danger)]">
              <span>保留：招标文件、招标文件解析结果、参考知识库选择</span>
              <span>清空：{workflowSwitchClearText}</span>
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-2.5">
              <Button variant="secondary" size="lg" onClick={cancelWorkflowSwitch} disabled={switchingWorkflow}>取消</Button>
              <Button variant="primary" size="lg" onClick={() => { void confirmWorkflowSwitch(); }} disabled={switchingWorkflow}>
                {switchingWorkflow ? '正在切换...' : '继续切换'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={exportTemplateDialogOpen} onOpenChange={(open) => !open && !isExporting && setExportTemplateDialogOpen(false)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] grid max-h-[min(780px,calc(100vh-48px))] w-[min(1120px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_minmax(0,1fr)_auto] gap-3.5 overflow-hidden rounded-[10px] border border-line bg-surface p-[18px] shadow-lg focus:outline-none max-[900px]:max-h-[calc(100vh-28px)] max-[900px]:w-[calc(100vw-28px)]">
            <div className="flex items-start justify-between gap-4 [&_h2]:mb-1 [&_h2]:mt-1.5 [&_h2]:text-[22px] [&_h2]:font-semibold [&_h2]:tracking-[-0.02em] [&_h2]:text-ink [&_p]:m-0 [&_p]:leading-[1.6] [&_p]:text-ink-secondary">
              <div>
                <span className="text-xs font-semibold uppercase tracking-[0.08em] text-brand">Word 导出</span>
                <Dialog.Title>选择导出模板</Dialog.Title>
                <Dialog.Description>选择一个已保存模板后继续导出。模板样式应用范围保持现有导出逻辑。</Dialog.Description>
              </div>
              <Dialog.Close
                className={buttonVariants({ variant: 'ghost', size: 'icon' })}
                type="button"
                aria-label="关闭模板选择"
                disabled={isExporting}
              >
                ×
              </Dialog.Close>
            </div>

            <div className="grid min-h-0 grid-cols-[minmax(220px,260px)_minmax(0,1fr)] gap-3 overflow-hidden max-[900px]:grid-cols-1 max-[900px]:grid-rows-[minmax(180px,0.42fr)_minmax(280px,0.58fr)]">
              <section className="grid grid-rows-[auto_minmax(0,1fr)] gap-2.5 p-3" aria-label="模板列表">
                <Input
                  className="h-[38px] rounded-lg border-line bg-surface"
                  type="text"
                  value={exportTemplateSearch}
                  onChange={(event) => setExportTemplateSearch(event.target.value)}
                  placeholder="搜索模板名称"
                />
                <div className="grid min-h-0 content-start gap-1.5 overflow-auto">
                  {exportTemplatesLoading ? (
                    <div className="grid min-h-[140px] place-items-center content-center gap-2 p-[18px] text-center text-sm text-ink-secondary [&_strong]:text-ink">
                      <strong>正在读取模板</strong><span>请稍候...</span>
                    </div>
                  ) : null}
                  {!exportTemplatesLoading && filteredExportTemplates.length === 0 ? (
                    <div className="grid min-h-[140px] place-items-center content-center gap-2 p-[18px] text-center text-sm text-ink-secondary [&_strong]:text-ink">
                      <strong>{exportTemplates.length ? '没有匹配模板' : '暂无可用模板'}</strong>
                      <span>{exportTemplates.length ? '请换个关键词搜索，或新建一个模板。' : '请先新建并保存模板，保存后再返回导出。'}</span>
                      <Button variant="secondary" size="lg" onClick={createExportTemplate} disabled={isExporting}>新建模板</Button>
                    </div>
                  ) : null}
                  {!exportTemplatesLoading && filteredExportTemplates.map((template) => {
                    const selected = selectedExportTemplate?.template_id === template.template_id;
                    return (
                      <button
                        type="button"
                        className={`block min-h-10 w-full cursor-pointer rounded-lg border px-[11px] py-[9px] text-left transition-colors ${selected ? 'border-brand bg-brand-subtle text-brand' : 'border-line bg-surface text-ink hover:border-brand-subtle hover:shadow-sm'}`}
                        key={template.template_id}
                        onClick={() => setSelectedExportTemplateId(template.template_id)}
                      >
                        <strong className="block truncate text-sm">{template.template_name}</strong>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-lg border border-line bg-surface-subtle" aria-label="模板预览">
                {selectedExportTemplate ? (
                  <>
                    <div className="flex items-center justify-between gap-3 border-b border-line bg-surface-subtle px-3.5 py-2.5 [&_strong]:truncate [&_strong]:text-ink">
                      <span className="text-xs font-semibold uppercase tracking-[0.08em] text-brand">预览</span>
                      <strong>{selectedExportTemplate.template_name}</strong>
                    </div>
                    <TemplatePreview config={selectedExportTemplate.config} previewStyle={exportTemplatePreviewStyle} />
                  </>
                ) : (
                  <div className="grid min-h-[140px] place-items-center content-center gap-2 p-[18px] text-center text-sm text-ink-secondary [&_strong]:text-ink">
                    <strong>暂无模板预览</strong>
                    <span>选择模板后会在这里显示预览。</span>
                  </div>
                )}
              </section>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5 pt-0">
              <Button variant="secondary" size="lg" onClick={createExportTemplate} disabled={isExporting}>新建模板</Button>
              <Dialog.Close className={buttonVariants({ variant: 'secondary', size: 'lg' })} type="button" disabled={isExporting}>取消</Dialog.Close>
              <Button variant="primary" size="lg" onClick={() => { void confirmExportTemplate(); }} disabled={exportTemplatesLoading || !selectedExportTemplate || isExporting}>继续导出</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={exportProgress.open}
        onOpenChange={(open) => {
          if (!open && !exportProgress.running) {
            setExportProgress(initialExportProgress);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[min(680px,calc(100vh-40px))] w-[min(560px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-[18px] overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg focus:outline-none">
            <div className="grid shrink-0 gap-2 [&_h2]:m-0 [&_h2]:text-[22px] [&_h2]:font-semibold [&_h2]:tracking-[-0.02em] [&_h2]:text-ink [&_p]:m-0 [&_p]:leading-[1.7] [&_p]:text-ink-secondary">
              <span className="text-xs font-semibold uppercase tracking-[0.08em] text-brand">Word 导出</span>
              <Dialog.Title>{exportProgress.running ? '正在导出 Word' : exportProgress.error ? '导出失败' : '导出完成'}</Dialog.Title>
              <Dialog.Description>
                {exportProgress.mermaidCount > 0
                  ? `本次包含 ${exportProgress.mermaidCount} 张 Mermaid 图，导出时会通过 mermaid.ink 转换成 Word 图片，速度受网络影响。`
                  : '正在将正文、表格和图片写入 Word 文档。'}
              </Dialog.Description>
            </div>
            <div className="grid min-h-0 flex-1 gap-3.5 overflow-auto [&_p]:m-0 [&_p]:text-[13px] [&_p]:leading-[1.7] [&_p]:text-ink-secondary">
              <div className="relative h-2.5 overflow-hidden rounded-full bg-brand-subtle" aria-label={`Word 导出进度 ${exportProgress.progress}%`}>
                <span className="block h-full rounded-full bg-surface transition-[width] duration-200" style={{ width: `${exportProgress.progress}%` }} />
              </div>
              <p>{exportProgress.message || '正在处理导出任务，请稍候。'}</p>
              {exportProgress.warnings.length > 0 && (
                <div className="grid gap-2 rounded-lg border border-[var(--status-warning-bg)] bg-[var(--status-warning-bg)] px-3.5 py-3 [&_strong]:text-[13px] [&_strong]:text-[var(--status-warning)] [&_small]:text-xs [&_small]:leading-[1.55] [&_small]:text-[var(--status-warning)]">
                  <strong>需要核对</strong>
                  {exportProgress.warnings.slice(0, 4).map((warning) => <small key={warning}>{warning}</small>)}
                  {exportProgress.warnings.length > 4 && <small>还有 {exportProgress.warnings.length - 4} 条图片提示，请打开导出的 Word 核对。</small>}
                </div>
              )}
              {!exportProgress.running && !exportProgress.error && shouldPromptResponseDeviation && responseDeviationAvailability && (
                <div className="mt-4 rounded-lg border border-brand-subtle bg-surface px-[17px] py-[15px] [&_strong]:mb-1 [&_strong]:block [&_strong]:text-brand [&_span]:text-[13px] [&_span]:text-brand">
                  <strong>{responseDeviationAvailability.workspaceStatus === 'stale' ? '偏离表来源已变化' : `已发现“${responseDeviationAvailability.templateTitle}”`}</strong>
                  <span>来源章节：{responseDeviationAvailability.sourceChapterTitle}。是否继续生成技术响应与偏离表？系统会复用当前招标原文和分析结果。</span>
                </div>
              )}
            </div>
            {!exportProgress.running && (
              <div className="flex shrink-0 flex-wrap justify-end gap-2.5">
                {!exportProgress.error && exportProgress.filePath && <Button variant="secondary" size="lg" onClick={() => { void handleOpenExportedFile(); }}>打开技术方案 Word</Button>}
                {shouldPromptResponseDeviation && !exportProgress.error ? <>
                  <Dialog.Close className={buttonVariants({ variant: 'secondary', size: 'lg' })} type="button">暂不处理</Dialog.Close>
                  <Button variant="primary" size="lg" onClick={enterResponseDeviationWorkbench}>进入偏离表工作台</Button>
                </> : (
                  <Dialog.Close
                    className={buttonVariants({ variant: exportProgress.filePath && !exportProgress.error ? 'secondary' : 'primary', size: 'lg' })}
                    type="button"
                  >
                    知道了
                  </Dialog.Close>
                )}
              </div>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <AgentQuestionDialog
        question={agentQuestion}
        submitting={answeringAgentQuestion}
        onSubmit={(optionId) => { void submitAgentQuestionAnswer(optionId); }}
        onDefer={deferAgentQuestion}
      />

      <WorkflowActionBar groups={toolbarGroups} label="技术方案工具条" />
      {confirmDialog}
    </div>
  );
}

export default TechnicalPlanHome;
