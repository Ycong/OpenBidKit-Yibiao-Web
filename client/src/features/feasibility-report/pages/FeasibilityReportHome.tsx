import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Stepper, Textarea, WorkflowActionBar, type WorkflowActionGroup, type StepperProps } from '../../../shared/ui/primitives';
import { useToast } from '../../../shared/ui';
import { cn } from '../../../shared/lib/cn';
import { feasibilityReportApi, feasibilityErrorMessage } from '../../../shared/api/feasibility-report';
import { sseManager } from '../../../shared/api/sse';
import { templatesApi, type TemplateDto } from '../../../shared/api/templates';
import { buildExportFormatCssVars } from '../../../shared/utils/exportFormatCss';
import { DEFAULT_EXPORT_FORMAT, type ExportFormatConfig } from '../../../shared/types/exportFormat';
import type { OutlineItem } from '../../../shared/types';
import { TemplatePreview } from '../../export-format/pages/ExportFormatPage';
import AnalysisPage from './AnalysisPage';
import ContentPage from './ContentPage';
import MaterialsPage from './MaterialsPage';
import OutlinePage from './OutlinePage';
import ParametersPage from './ParametersPage';
import SourcesPage from './SourcesPage';
import type {
  FeasibilityExportOptions,
  FeasibilityOutlineTemplate,
  FeasibilityProjectInfo,
  FeasibilityReportState,
  FeasibilityReportStep,
  FeasibilityTaskEvent,
} from '../types';
import {
  DEFAULT_FEASIBILITY_EXPORT_OPTIONS,
  DEFAULT_FEASIBILITY_PROJECT_INFO,
  FEASIBILITY_STEPS,
  FEASIBILITY_STEP_LABELS,
  collectFeasibilityLeaves,
} from '../types';

interface FeasibilityReportHomeProps {
  registerLeaveGuard?: (guard: ((nextSection?: string) => Promise<boolean>) | null) => void;
  urlStep?: string;
  onStepChange?: (step: string, options?: { replace?: boolean }) => void;
}

const initialExportProgress = {
  open: false,
  running: false,
  progress: 0,
  message: '',
  warnings: [] as string[],
  error: '',
};

const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';
const MODAL_CARD = 'fixed left-1/2 top-1/2 z-[101] grid max-h-[calc(100vh_-_48px)] w-[min(640px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 gap-3.5 overflow-auto rounded-[10px] border border-line bg-surface p-[22px] shadow-[var(--yb-shadow-modal)]';
const EXPORT_DIALOG = 'fixed left-1/2 top-1/2 z-[101] grid max-h-[min(780px,calc(100vh_-_48px))] w-[min(1120px,calc(100vw_-_48px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-3.5 overflow-hidden rounded-[10px] border border-line bg-surface p-[18px] shadow-[var(--yb-shadow-modal)] max-[900px]:max-h-[calc(100vh_-_28px)] max-[900px]:w-[calc(100vw_-_28px)]';
const EXPORT_HEAD = 'flex items-start justify-between gap-4';
const EXPORT_TITLE = 'mt-[5px] mb-[3px] text-[22px] tracking-[-0.02em] text-ink';
const EXPORT_DESC = 'm-0 leading-[1.6] text-ink-secondary';
const CLOSE_BUTTON = 'h-8 w-8 cursor-pointer rounded-full border border-line bg-surface-subtle text-[22px] leading-none text-ink-secondary';
const EXPORT_BODY = 'grid min-h-0 grid-cols-[minmax(220px,260px)_minmax(0,1fr)] gap-3 overflow-hidden max-[900px]:grid-cols-1 max-[900px]:grid-rows-[minmax(180px,0.42fr)_minmax(280px,0.58fr)]';
const TEMPLATE_LIST_PANEL = 'grid min-w-0 min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-2.5 overflow-hidden rounded-lg border border-line bg-surface-subtle p-3';
const TEMPLATE_SEARCH = 'h-[38px] w-full rounded-lg border border-line bg-surface px-3 text-ink outline-none focus:border-brand/50 focus:shadow-[var(--yb-focus-ring)]';
const TEMPLATE_LIST = 'grid min-h-0 content-start gap-[7px] overflow-auto';
const TEMPLATE_ROW = 'block min-h-[40px] w-full cursor-pointer rounded-lg border border-line bg-surface px-[11px] py-[9px] text-left text-ink transition-[background-color,border-color,box-shadow,color,transform] duration-[140ms] ease-[ease]';
const TEMPLATE_ROW_NAME = 'block overflow-hidden text-ellipsis whitespace-nowrap text-sm';
const TEMPLATE_EMPTY = 'grid min-h-[140px] place-items-center content-center gap-2 p-[18px] text-center text-ink-secondary';
const TEMPLATE_EMPTY_STRONG = 'text-ink';
const TEMPLATE_PREVIEW = 'grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-lg border border-line bg-surface-subtle';
const TEMPLATE_PREVIEW_HEAD = 'flex items-center justify-between gap-3 border-b border-line bg-surface-subtle px-3.5 py-2.5';
const TEMPLATE_PREVIEW_NAME = 'overflow-hidden text-ellipsis whitespace-nowrap text-ink';
const DIALOG_ACTIONS = 'flex flex-none flex-wrap justify-end gap-2.5';
const PROGRESS_CARD = 'fixed left-1/2 top-1/2 z-[101] flex max-h-[min(680px,calc(100vh_-_40px))] w-[min(560px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-[18px] overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-[var(--yb-shadow-lg)]';
const PROGRESS_HEAD = 'grid flex-none gap-2';
const PROGRESS_TITLE = 'm-0 text-[22px] tracking-[-0.02em] text-ink';
const PROGRESS_DESC = 'm-0 leading-[1.7] text-ink-secondary';
const PROGRESS_BODY = 'grid min-h-0 flex-auto gap-3.5 overflow-auto';
const WARNING_LIST = 'grid gap-2 rounded-lg border border-[var(--status-warning)]/20 bg-[var(--status-warning-bg)] px-3.5 py-3';
const WARNING_TITLE = 'text-[13px] text-[var(--status-warning)]';
const WARNING_TEXT = 'text-xs leading-[1.55] text-[var(--status-warning)]';

const emptyState: FeasibilityReportState = {
  step: 'materials',
  projectInfo: DEFAULT_FEASIBILITY_PROJECT_INFO,
  sourceFiles: [],
  analysisMarkdown: '',
  outlineTemplate: 'government',
  targetWords: 30000,
  referenceDocumentIds: [],
  keyParametersMarkdown: '',
  outlineData: null,
};

function isActiveStatus(status?: string) {
  return status === 'running' || status === 'pausing';
}

function sameProjectInfo(left: FeasibilityProjectInfo, right: FeasibilityProjectInfo) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function FeasibilityReportHome({ registerLeaveGuard, urlStep, onStepChange }: FeasibilityReportHomeProps) {
  const { showToast } = useToast();
  const [state, setState] = useState<FeasibilityReportState>(emptyState);
  const stateRef = useRef<FeasibilityReportState>(emptyState);
  const [stateLoaded, setStateLoaded] = useState(false);
  const lastBlockedProjectNameToastAtRef = useRef(0);
  const [draftProjectInfo, setDraftProjectInfo] = useState<FeasibilityProjectInfo>(DEFAULT_FEASIBILITY_PROJECT_INFO);
  const [analysisDraft, setAnalysisDraft] = useState('');
  const [parametersDraft, setParametersDraft] = useState('');
  const [busyImport, setBusyImport] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustRequirement, setAdjustRequirement] = useState('');
  const [adjustSubmitting, setAdjustSubmitting] = useState(false);
  const [exportOptions, setExportOptions] = useState<FeasibilityExportOptions>(DEFAULT_FEASIBILITY_EXPORT_OPTIONS);
  const [exportTemplateDialogOpen, setExportTemplateDialogOpen] = useState(false);
  const [exportTemplates, setExportTemplates] = useState<TemplateDto[]>([]);
  const [exportTemplatesLoading, setExportTemplatesLoading] = useState(false);
  const [exportTemplateSearch, setExportTemplateSearch] = useState('');
  const [selectedExportTemplateId, setSelectedExportTemplateId] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(initialExportProgress);

  const activeIndex = Math.max(0, FEASIBILITY_STEPS.indexOf(state.step));
  const analysisRunning = isActiveStatus(state.analysisTask?.status);
  const outlineRunning = isActiveStatus(state.outlineTask?.status);
  const outlineAdjusting = isActiveStatus(state.outlineAdjustmentTask?.status);
  const parametersRunning = isActiveStatus(state.parametersTask?.status);
  const contentRunning = isActiveStatus(state.contentTask?.status);
  const contentPaused = state.contentTask?.status === 'paused';
  const reviewRunning = isActiveStatus(state.humanWritingTask?.status);
  const anyRunning = analysisRunning || outlineRunning || outlineAdjusting || parametersRunning || contentRunning || reviewRunning;
  const generatedContentCount = state.outlineData?.outline
    ? collectFeasibilityLeaves(state.outlineData.outline).filter((item) => item.content?.trim()).length
    : 0;
  const selectedExportTemplate = exportTemplates.find((item) => item.template_id === selectedExportTemplateId) || null;
  const filteredExportTemplates = useMemo(() => {
    const keyword = exportTemplateSearch.trim().toLowerCase();
    if (!keyword) return exportTemplates;
    return exportTemplates.filter((template) => template.template_name.toLowerCase().includes(keyword));
  }, [exportTemplateSearch, exportTemplates]);
  const exportPreviewStyle = useMemo(
    () => buildExportFormatCssVars((selectedExportTemplate?.config || DEFAULT_EXPORT_FORMAT) as unknown as ExportFormatConfig),
    [selectedExportTemplate],
  );

  const applyLoadedState = useCallback((next: FeasibilityReportState) => {
    stateRef.current = next;
    setState(next);
    setDraftProjectInfo(next.projectInfo);
    setAnalysisDraft(next.analysisMarkdown);
    setParametersDraft(next.keyParametersMarkdown);
  }, []);

  // SSE/轮询回传的状态：不覆盖用户尚未保存的本地草稿（仅当草稿与旧持久值一致时同步）。
  const applyIncomingState = useCallback((next: FeasibilityReportState) => {
    const prev = stateRef.current;
    stateRef.current = next;
    setAnalysisDraft((draft) => (draft === prev.analysisMarkdown ? next.analysisMarkdown : draft));
    setParametersDraft((draft) => (draft === prev.keyParametersMarkdown ? next.keyParametersMarkdown : draft));
    setDraftProjectInfo((draft) => (sameProjectInfo(draft, prev.projectInfo) ? next.projectInfo : draft));
    setState(next);
  }, []);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = sseManager.subscribe('feasibility-report', (payload) => {
      const event = payload as FeasibilityTaskEvent;
      if (event?.state) applyIncomingState(event.state);
    });
    void feasibilityReportApi.loadState()
      .then((next) => {
        if (!mounted) return;
        applyLoadedState(next);
        setStateLoaded(true);
      })
      .catch((error) => {
        if (!mounted) return;
        showToast(feasibilityErrorMessage(error, '读取可研状态失败'), 'error');
        setStateLoaded(true);
      });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [applyIncomingState, applyLoadedState, showToast]);

  // SSE 断线重连期间可能丢失事件；有任务运行时以轮询兜底，确保进度与产出可恢复。
  useEffect(() => {
    if (!anyRunning) return undefined;
    const timer = window.setInterval(() => {
      void feasibilityReportApi.loadState().then(applyIncomingState).catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [anyRunning, applyIncomingState]);

  useEffect(() => {
    const guard = Object.assign(async () => {
      if (anyRunning) {
        showToast('后台任务仍在运行，离开页面不会取消任务。', 'info');
      }
      return true;
    }, { hasPendingChanges: () => anyRunning });
    registerLeaveGuard?.(guard);
    return () => registerLeaveGuard?.(null);
  }, [anyRunning, registerLeaveGuard, showToast]);

  const persistProjectInfoIfNeeded = async (): Promise<FeasibilityReportState> => {
    if (sameProjectInfo(draftProjectInfo, stateRef.current.projectInfo)) return stateRef.current;
    const saved = await feasibilityReportApi.saveProjectInfo(draftProjectInfo);
    applyLoadedState(saved);
    return saved;
  };

  const persistAnalysisIfNeeded = async () => {
    if (analysisDraft === stateRef.current.analysisMarkdown) return;
    const next = await feasibilityReportApi.saveAnalysis(analysisDraft);
    applyLoadedState(next);
  };

  const persistParametersIfNeeded = async () => {
    if (parametersDraft === stateRef.current.keyParametersMarkdown) return;
    const next = await feasibilityReportApi.saveKeyParameters(parametersDraft);
    applyLoadedState(next);
  };

  const switchStep = async (step: FeasibilityReportStep, options?: { replace?: boolean }) => {
    if (step !== 'materials' && !draftProjectInfo.projectName.trim()) {
      const now = Date.now();
      if (now - lastBlockedProjectNameToastAtRef.current > 800) {
        lastBlockedProjectNameToastAtRef.current = now;
        showToast('请先填写项目名称', 'info');
      }
      onStepChange?.('materials', { replace: true });
      return;
    }
    const movingForward = FEASIBILITY_STEPS.indexOf(step) > activeIndex;
    try {
      if (stateRef.current.step === 'materials') {
        await persistProjectInfoIfNeeded();
      }
      if (movingForward && stateRef.current.step === 'analysis') {
        await persistAnalysisIfNeeded();
      }
      if (movingForward && stateRef.current.step === 'parameters') {
        await persistParametersIfNeeded();
      }
      const next = await feasibilityReportApi.updateStep(step);
      applyIncomingState({ ...next, step });
      onStepChange?.(step, options);
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '保存当前步骤失败'), 'error');
    }
  };

  // URL ↔ 可研步骤双向同步（深链刷新 / 浏览器前进后退恢复原步骤）。
  const validStep = urlStep && (FEASIBILITY_STEPS as string[]).includes(urlStep)
    ? (urlStep as FeasibilityReportStep)
    : null;
  useEffect(() => {
    if (!stateLoaded || !validStep || validStep === state.step) return;
    void switchStep(validStep, { replace: true });
  }, [validStep, state.step, stateLoaded]);

  useEffect(() => {
    if (!stateLoaded || !onStepChange || (validStep && validStep !== state.step)) return;
    onStepChange(state.step, { replace: true });
  }, [onStepChange, validStep, state.step, stateLoaded]);

  const goToOffset = async (offset: number) => {
    const next = FEASIBILITY_STEPS[activeIndex + offset];
    if (next) await switchStep(next);
  };

  const importSources = async (files: File[]) => {
    if (!files.length) return;
    setBusyImport(true);
    try {
      const result = await feasibilityReportApi.importSources(files);
      if (!result?.success) {
        showToast(result?.message || '未导入文件', 'error');
        return;
      }
      if (result.state) applyLoadedState(result.state);
      else applyLoadedState(await feasibilityReportApi.loadState());
      showToast(result.message || '资料已导入', result.errors?.length ? 'info' : 'success');
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '资料导入失败'), 'error');
    } finally {
      setBusyImport(false);
    }
  };

  const removeSource = async (sourceId: string) => {
    try {
      const result = await feasibilityReportApi.removeSource(sourceId);
      if (result.state) applyLoadedState(result.state);
      if (!result.success) {
        showToast(result.message || '移除失败', 'error');
        return;
      }
      showToast(result.message || '已移除资料', 'success');
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '移除资料失败'), 'error');
    }
  };

  const startAnalysis = async () => {
    try {
      await persistProjectInfoIfNeeded();
      const next = await feasibilityReportApi.startAnalysis();
      applyIncomingState(next);
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '启动分析失败'), 'error');
    }
  };

  const saveAnalysis = async () => {
    setSaving(true);
    try {
      const next = await feasibilityReportApi.saveAnalysis(analysisDraft);
      applyLoadedState(next);
      showToast('资料分析已保存', 'success');
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '保存分析失败'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const startOutline = async (config: { outlineTemplate: FeasibilityOutlineTemplate; targetWords: number; referenceDocumentIds: string[] }) => {
    const next = await feasibilityReportApi.startOutline(config);
    applyIncomingState(next);
  };

  const saveKeyParameters = async () => {
    setSaving(true);
    try {
      const next = await feasibilityReportApi.saveKeyParameters(parametersDraft);
      applyLoadedState(next);
      showToast('关键参数已保存', 'success');
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '保存关键参数失败'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const openAdjustDialog = () => {
    if (!state.outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }
    setAdjustRequirement('');
    setAdjustOpen(true);
  };

  const submitAdjust = async () => {
    const requirement = adjustRequirement.trim();
    if (!requirement) {
      showToast('请填写目录调整要求', 'info');
      return;
    }
    setAdjustSubmitting(true);
    try {
      const next = await feasibilityReportApi.startOutlineAdjustment(requirement);
      applyIncomingState(next);
      setAdjustOpen(false);
      showToast('目录调整任务已启动', 'success');
    } catch (error) {
      showToast(feasibilityErrorMessage(error, '启动目录调整失败'), 'error');
    } finally {
      setAdjustSubmitting(false);
    }
  };

  const loadExportTemplates = useCallback(async () => {
    setExportTemplatesLoading(true);
    try {
      const templates = await templatesApi.list();
      const nextTemplates = templates || [];
      setExportTemplates(nextTemplates);
      setSelectedExportTemplateId((prev) => (nextTemplates.some((item) => item.template_id === prev) ? prev : nextTemplates[0]?.template_id || ''));
    } catch (error) {
      setExportTemplates([]);
      setSelectedExportTemplateId('');
      showToast(feasibilityErrorMessage(error, '读取导出模板失败'), 'error');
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

  const runExportWord = async (exportFormat: ExportFormatConfig) => {
    if (!state.outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }
    const requestId = `export-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let unsubscribe: (() => void) | undefined;
    try {
      setIsExporting(true);
      setExportProgress({ ...initialExportProgress, open: true, running: true, progress: 2, message: '正在准备导出 Word。' });
      unsubscribe = window.yibiao?.export.onWordExportProgress((event) => {
        if (event.requestId && event.requestId !== requestId) return;
        setExportProgress((prev) => ({
          ...prev,
          open: true,
          running: event.phase === 'running',
          progress: event.progress,
          message: event.message,
          warnings: event.warnings || prev.warnings,
          error: event.phase === 'error' ? event.message : '',
        }));
      });
      if (!window.yibiao?.export?.exportWord) throw new Error('当前环境不支持 Word 导出');
      const result = await window.yibiao.export.exportWord({
        requestId,
        project_name: state.projectInfo.projectName || '可行性研究报告',
        outline: state.outlineData.outline,
        export_format: exportFormat,
        feasibility_options: {
          ...exportOptions,
          documentCode: String(exportOptions.documentCode || '').trim() || `KYBG-${Date.now().toString().slice(-6)}`,
          project_info: state.projectInfo,
        },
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
        message: result?.message || 'Word 已导出，请打开文档核对封面、附表和正文。',
        warnings: result?.warnings || prev.warnings,
      }));
      showToast(result?.message || 'Word 已导出', result?.warnings?.length ? 'info' : 'success');
    } catch (error) {
      const message = feasibilityErrorMessage(error, '导出失败');
      setExportProgress((prev) => ({ ...prev, open: true, running: false, progress: 100, message, error: message }));
      showToast(message, 'error');
    } finally {
      setIsExporting(false);
      unsubscribe?.();
    }
  };

  const confirmExportTemplate = async () => {
    if (!selectedExportTemplate) {
      setExportTemplateDialogOpen(false);
      await runExportWord(DEFAULT_EXPORT_FORMAT);
      return;
    }
    setExportTemplateDialogOpen(false);
    await runExportWord(selectedExportTemplate.config as unknown as ExportFormatConfig);
  };

  const aiAdjustDisabled = !state.outlineData?.outline?.length || outlineRunning || outlineAdjusting;
  const aiAdjustTooltip = outlineAdjusting
    ? 'AI 正在按要求调整目录，请稍候'
    : outlineRunning || !state.outlineData?.outline?.length
      ? '目录生成结束后才能使用 AI 调整'
      : '输入调整要求，让 AI 修改当前目录';

  const nextDisabled = state.step === 'materials'
    ? !draftProjectInfo.projectName.trim()
    : state.step === 'sources'
      ? busyImport
      : state.step === 'analysis'
        ? !analysisDraft.trim() || analysisRunning
        : state.step === 'outline'
          ? !state.outlineData?.outline?.length || outlineRunning || outlineAdjusting
          : state.step === 'parameters'
            ? !parametersDraft.trim() || parametersRunning
            : true;

  const previousAction = {
    id: 'previous-step',
    label: '上一步',
    disabled: activeIndex <= 0 || anyRunning,
    tooltip: activeIndex <= 0 ? '当前已经是第一步' : `返回${FEASIBILITY_STEP_LABELS[FEASIBILITY_STEPS[activeIndex - 1]]}`,
    onClick: () => { void goToOffset(-1); },
  };

  const toolbarGroups: WorkflowActionGroup[] = [
    {
      id: 'feasibility-reset',
      actions: [{ id: 'reset', label: '重置', variant: 'danger', onClick: () => setResetOpen(true) }],
    },
    ...(state.step === 'outline' ? [{
      id: 'feasibility-ai',
      actions: [{
        id: 'ai-adjust',
        label: outlineAdjusting ? 'AI调整中' : 'AI调整',
        variant: 'primary' as const,
        disabled: aiAdjustDisabled,
        tooltip: aiAdjustTooltip,
        onClick: openAdjustDialog,
      }],
    }] : []),
    {
      id: 'feasibility-navigation',
      actions: state.step === 'content'
        ? [
          previousAction,
          {
            id: 'export-word',
            label: isExporting ? '导出中...' : '导出 Word',
            variant: 'primary',
            disabled: contentRunning || reviewRunning || isExporting || !state.outlineData,
            tooltip: contentRunning || reviewRunning
              ? '正文生成或暂停处理中，完成暂停后再导出'
              : isExporting
                ? 'Word 正在导出，请稍候'
                : contentPaused
                  ? '正文生成已暂停，可导出当前已完成内容'
                  : generatedContentCount
                    ? '导出当前可行性研究报告正文（含封面、编制说明与附表选项）'
                    : '可导出空目录文档，建议先生成正文',
            onClick: () => { void openExportTemplateDialog(); },
          },
        ]
        : [
          previousAction,
          {
            id: 'next-step',
            label: '下一步',
            variant: 'primary',
            disabled: nextDisabled,
            tooltip: nextDisabled ? '请先完成本步骤' : `进入${FEASIBILITY_STEP_LABELS[FEASIBILITY_STEPS[activeIndex + 1]]}`,
            onClick: () => { void goToOffset(1); },
          },
        ],
    },
  ];

  const stepperItems: StepperProps['steps'] = FEASIBILITY_STEPS.map((step) => ({
    id: step,
    label: FEASIBILITY_STEP_LABELS[step],
    status: FEASIBILITY_STEPS.indexOf(step) < activeIndex ? 'completed' : step === state.step ? 'current' : 'locked',
  }));

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col gap-[18px] overflow-hidden">
      <Stepper
        steps={stepperItems}
        activeId={state.step}
        onSelect={(step) => { void switchStep(step as FeasibilityReportStep); }}
        className="shrink-0 rounded-lg border border-line"
        ariaLabel="可研报告流程步骤"
      />
      {state.step === 'materials' && (
        <MaterialsPage projectInfo={draftProjectInfo} onProjectInfoChange={setDraftProjectInfo} />
      )}
      {state.step === 'sources' && (
        <SourcesPage sourceFiles={state.sourceFiles} busy={busyImport} onImport={importSources} onRemove={removeSource} />
      )}
      {state.step === 'analysis' && (
        <AnalysisPage
          analysisMarkdown={analysisDraft}
          task={state.analysisTask}
          running={analysisRunning}
          saving={saving}
          dirty={analysisDraft !== state.analysisMarkdown}
          onChange={setAnalysisDraft}
          onSave={saveAnalysis}
          onStart={startAnalysis}
        />
      )}
      {state.step === 'outline' && (
        <OutlinePage
          outlineTemplate={state.outlineTemplate}
          targetWords={state.targetWords}
          referenceDocumentIds={state.referenceDocumentIds}
          outlineData={state.outlineData}
          task={outlineAdjusting ? state.outlineAdjustmentTask : state.outlineTask}
          running={outlineRunning || outlineAdjusting}
          locked={contentRunning || contentPaused || reviewRunning || outlineAdjusting}
          hasAnalysis={Boolean(state.analysisMarkdown.trim())}
          onConfigChange={async (config) => {
            const next = await feasibilityReportApi.saveOutlineConfig(config);
            applyIncomingState(next);
          }}
          onOutlineSaved={async (request) => {
            const next = await feasibilityReportApi.saveOutline(request);
            applyIncomingState(next);
          }}
          onStart={startOutline}
        />
      )}
      {state.step === 'parameters' && (
        <ParametersPage
          keyParametersMarkdown={parametersDraft}
          task={state.parametersTask}
          running={parametersRunning}
          saving={saving}
          dirty={parametersDraft !== state.keyParametersMarkdown}
          hasOutline={Boolean(state.outlineData?.outline?.length)}
          onChange={setParametersDraft}
          onSave={saveKeyParameters}
          onStart={async () => {
            try {
              const next = await feasibilityReportApi.startParameters();
              applyIncomingState(next);
            } catch (error) {
              showToast(feasibilityErrorMessage(error, '启动关键参数生成失败'), 'error');
            }
          }}
        />
      )}
      {state.step === 'content' && (
        <ContentPage
          outlineData={state.outlineData}
          contentTask={state.contentTask}
          humanWritingTask={state.humanWritingTask}
          generating={contentRunning}
          reviewing={reviewRunning}
          locked={contentRunning || contentPaused || reviewRunning}
          hasKeyParameters={Boolean(state.keyParametersMarkdown.trim())}
          onSave={async (item: OutlineItem, content: string) => {
            const next = await feasibilityReportApi.saveChapterContent({ nodeId: item.id, content });
            applyIncomingState(next);
            showToast('章节已保存', 'success');
          }}
          onStart={async (payload) => {
            const next = await feasibilityReportApi.startContent(payload);
            applyIncomingState(next);
          }}
          onPause={async () => {
            const next = await feasibilityReportApi.pauseContent();
            applyIncomingState(next);
          }}
        />
      )}

      <WorkflowActionBar groups={toolbarGroups} label="可行性研究报告工具条" />

      <Dialog.Root open={resetOpen} onOpenChange={setResetOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={MODAL_CARD}>
            <span className={SECTION_KICKER}>重置</span>
            <Dialog.Title asChild><h2 className="m-0 text-[20px] text-ink">重置可研报告？</h2></Dialog.Title>
            <Dialog.Description asChild>
              <p className="m-0 leading-[1.6] text-ink-secondary">将清空本模块的项目资料、分析、目录、关键参数和正文，不影响技术方案、知识库和其他功能。</p>
            </Dialog.Description>
            <div className="flex justify-end gap-2.5">
              <Button size="lg" type="button" variant="secondary" onClick={() => setResetOpen(false)}>取消</Button>
              <Button size="lg"
                type="button"
                variant="danger"
                onClick={() => {
                  void feasibilityReportApi.clear().then(async (result) => {
                    setResetOpen(false);
                    applyLoadedState(result.state || await feasibilityReportApi.loadState());
                    showToast(result.message || '已重置', 'success');
                  }).catch((error) => showToast(feasibilityErrorMessage(error, '重置失败'), 'error'));
                }}
              >确认重置</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={adjustOpen} onOpenChange={(open) => { if (!adjustSubmitting) setAdjustOpen(open); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={MODAL_CARD}>
            <span className={SECTION_KICKER}>AI 调整</span>
            <Dialog.Title asChild><h2 className="m-0 text-[20px] text-ink">调整当前报告目录</h2></Dialog.Title>
            <Dialog.Description asChild>
              <p className="m-0 leading-[1.6] text-ink-secondary">输入你的调整要求，AI 会以当前最新目录为基础修改；与要求无关的节点保持原样。调整完成后旧关键参数和正文会被清空。</p>
            </Dialog.Description>
            <label className="grid gap-1.5 text-[13px] text-ink-secondary">
              <span>调整要求</span>
              <Textarea
                className="min-h-[150px] resize-y"
                value={adjustRequirement}
                onChange={(event) => setAdjustRequirement(event.target.value)}
                placeholder="例如：将“项目概况”和“编制依据”合并为一节；在“建设方案”下增加“智慧园区方案”小节。"
                disabled={adjustSubmitting}
              />
            </label>
            <div className="flex justify-end gap-2.5">
              <Button size="lg" type="button" variant="secondary" onClick={() => setAdjustOpen(false)} disabled={adjustSubmitting}>取消</Button>
              <Button size="lg" type="button" onClick={() => { void submitAdjust(); }} disabled={adjustSubmitting || !adjustRequirement.trim()}>
                {adjustSubmitting ? '正在启动...' : '开始调整'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={exportTemplateDialogOpen} onOpenChange={(open) => { if (!open && !isExporting) setExportTemplateDialogOpen(false); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={EXPORT_DIALOG}>
            <div className={EXPORT_HEAD}>
              <div>
                <span className={SECTION_KICKER}>Word 导出</span>
                <Dialog.Title className={EXPORT_TITLE}>选择导出模板</Dialog.Title>
                <Dialog.Description className={EXPORT_DESC}>选择一个已保存模板后继续导出。可研封面、编制说明和基本情况附表在下方单独确认；无财务测算时只会生成项目基本情况表。</Dialog.Description>
              </div>
              <Dialog.Close className={CLOSE_BUTTON} type="button" aria-label="关闭模板选择" disabled={isExporting}>×</Dialog.Close>
            </div>

            <div className="grid grid-cols-3 gap-x-4 gap-y-3 rounded-lg border border-line bg-surface-subtle px-3.5 py-3 max-[900px]:grid-cols-1">
              <label className="flex min-w-0 items-center justify-between gap-2.5 text-[13px] text-ink">
                <span>可研专用封面</span>
                <input className="h-4 w-4 shrink-0" type="checkbox" checked={exportOptions.includeCover} onChange={(event) => setExportOptions((prev) => ({ ...prev, includeCover: event.target.checked }))} aria-label="可研专用封面" />
              </label>
              <label className="flex min-w-0 items-center justify-between gap-2.5 text-[13px] text-ink">
                <span>编制说明</span>
                <input className="h-4 w-4 shrink-0" type="checkbox" checked={exportOptions.includePreparationNotes} onChange={(event) => setExportOptions((prev) => ({ ...prev, includePreparationNotes: event.target.checked }))} aria-label="编制说明" />
              </label>
              <label className="flex min-w-0 items-center justify-between gap-2.5 text-[13px] text-ink">
                <span>基本情况附表</span>
                <input className="h-4 w-4 shrink-0" type="checkbox" checked={exportOptions.includeAppendixTables} onChange={(event) => setExportOptions((prev) => ({ ...prev, includeAppendixTables: event.target.checked }))} aria-label="基本情况附表" />
              </label>
              <label className="grid min-w-0 gap-1.5 text-[13px] text-ink-secondary">
                <span>编制单位</span>
                <Input value={exportOptions.preparationUnit} onChange={(event) => setExportOptions((prev) => ({ ...prev, preparationUnit: event.target.value }))} placeholder="可行性研究报告编制中心" />
              </label>
              <label className="grid min-w-0 gap-1.5 text-[13px] text-ink-secondary">
                <span>密级</span>
                <Input value={exportOptions.securityLevel} onChange={(event) => setExportOptions((prev) => ({ ...prev, securityLevel: event.target.value }))} placeholder="内部资料 / 普通" />
              </label>
              <label className="grid min-w-0 gap-1.5 text-[13px] text-ink-secondary">
                <span>文档号</span>
                <Input value={exportOptions.documentCode} onChange={(event) => setExportOptions((prev) => ({ ...prev, documentCode: event.target.value }))} placeholder="留空则自动生成 KYBG- 编号" />
              </label>
            </div>

            <div className={EXPORT_BODY}>
              <section className={TEMPLATE_LIST_PANEL} aria-label="模板列表">
                <input
                  className={TEMPLATE_SEARCH}
                  type="text"
                  value={exportTemplateSearch}
                  onChange={(event) => setExportTemplateSearch(event.target.value)}
                  placeholder="搜索模板名称"
                />
                <div className={TEMPLATE_LIST}>
                  {exportTemplatesLoading ? (
                    <div className={TEMPLATE_EMPTY}><strong className={TEMPLATE_EMPTY_STRONG}>正在读取模板</strong><span>请稍候...</span></div>
                  ) : null}
                  {!exportTemplatesLoading && filteredExportTemplates.length === 0 ? (
                    <div className={TEMPLATE_EMPTY}>
                      <strong className={TEMPLATE_EMPTY_STRONG}>{exportTemplates.length ? '没有匹配模板' : '暂无已保存模板'}</strong>
                      <span>{exportTemplates.length ? '请换个关键词搜索。' : '将使用系统默认排版导出；也可先在“格式管理”中保存模板。'}</span>
                    </div>
                  ) : null}
                  {!exportTemplatesLoading && filteredExportTemplates.map((template) => {
                    const selected = selectedExportTemplate?.template_id === template.template_id;
                    return (
                      <button
                        type="button"
                        className={cn(
                          TEMPLATE_ROW,
                          selected
                            ? 'border-brand/35 bg-brand-subtle text-brand shadow-none'
                            : 'hover:border-brand-subtle hover:shadow-[var(--yb-shadow-sm)]',
                        )}
                        key={template.template_id}
                        onClick={() => setSelectedExportTemplateId(template.template_id)}
                      >
                        <strong className={TEMPLATE_ROW_NAME}>{template.template_name}</strong>
                      </button>
                    );
                  })}
                </div>
              </section>
              <section className={TEMPLATE_PREVIEW} aria-label="模板预览">
                {selectedExportTemplate ? (
                  <>
                    <div className={TEMPLATE_PREVIEW_HEAD}>
                      <span className={SECTION_KICKER}>预览</span>
                      <strong className={TEMPLATE_PREVIEW_NAME}>{selectedExportTemplate.template_name}</strong>
                    </div>
                    <TemplatePreview config={selectedExportTemplate.config as unknown as ExportFormatConfig} previewStyle={exportPreviewStyle} />
                  </>
                ) : (
                  <div className={TEMPLATE_EMPTY}>
                    <strong className={TEMPLATE_EMPTY_STRONG}>暂无模板预览</strong>
                    <span>{exportTemplatesLoading ? '模板读取中...' : '未选择模板时将使用默认排版导出。'}</span>
                  </div>
                )}
              </section>
            </div>

            <div className={DIALOG_ACTIONS}>
              <Dialog.Close asChild>
                <Button size="lg" variant="secondary" disabled={isExporting}>取消</Button>
              </Dialog.Close>
              <Button size="lg" type="button" onClick={() => { void confirmExportTemplate(); }} disabled={exportTemplatesLoading || isExporting}>
                {selectedExportTemplate ? '继续导出' : '使用默认排版导出'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={exportProgress.open}
        onOpenChange={(open) => {
          if (!open && !exportProgress.running) setExportProgress(initialExportProgress);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={PROGRESS_CARD}>
            <div className={PROGRESS_HEAD}>
              <span className={SECTION_KICKER}>Word 导出</span>
              <Dialog.Title className={PROGRESS_TITLE}>{exportProgress.running ? '正在导出 Word' : exportProgress.error ? '导出失败' : '导出完成'}</Dialog.Title>
              <Dialog.Description className={PROGRESS_DESC}>正在将正文、表格和图片写入 Word 文档，并按选项附加封面、编制说明和附表。</Dialog.Description>
            </div>
            <div className={PROGRESS_BODY}>
              <div className="relative h-2.5 overflow-hidden rounded-full bg-brand-subtle" aria-label={`Word 导出进度 ${exportProgress.progress}%`}>
                <span
                  className="block h-full rounded-[inherit] bg-surface transition-[width] duration-[180ms] ease-[ease]"
                  style={{ width: `${Math.max(0, Math.min(100, exportProgress.progress))}%` }}
                />
              </div>
              <p className="m-0 text-[13px] leading-[1.7] text-ink-secondary">{exportProgress.message || '正在处理导出任务，请稍候。'}</p>
              {exportProgress.warnings.length > 0 && (
                <div className={WARNING_LIST}>
                  <strong className={WARNING_TITLE}>需要核对</strong>
                  {exportProgress.warnings.slice(0, 4).map((warning) => <small className={WARNING_TEXT} key={warning}>{warning}</small>)}
                  {exportProgress.warnings.length > 4 && <small className={WARNING_TEXT}>还有 {exportProgress.warnings.length - 4} 条提示，请打开导出的 Word 核对。</small>}
                </div>
              )}
            </div>
            {!exportProgress.running && (
              <div className={DIALOG_ACTIONS}>
                <Dialog.Close asChild>
                  <Button size="lg" type="button">知道了</Button>
                </Dialog.Close>
              </div>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export default FeasibilityReportHome;
