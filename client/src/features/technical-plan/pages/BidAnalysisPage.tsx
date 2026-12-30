import * as Dialog from '@radix-ui/react-dialog';
import { Settings as SettingsIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useBidAnalysisCatalog, type BidAnalysisCatalogTask } from '../hooks/useBidAnalysisCatalog';
import { MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import { Button, Card } from '../../../shared/ui/primitives';
import { useConfirmAction } from '../hooks/useConfirmAction';
import BidSectionSelectorDialog from '../components/BidSectionSelectorDialog';
import type { BackgroundTaskState, BidAnalysisMode, BidAnalysisTasks, BidAnalysisTaskState, BidSectionChoice, BidSectionExtractionStatus, BidSectionMode, DetectedBidSection, TechnicalPlanState } from '../types';

interface BidAnalysisPageProps {
  hasTenderFile: boolean;
  mode: BidAnalysisMode;
  selectedTaskIds: string[];
  bidSectionMode: BidSectionMode;
  bidSectionAutoEnabled: boolean;
  bidSectionAutoMode: BidSectionMode | null;
  bidSections: DetectedBidSection[];
  bidSectionExtractionTask?: BackgroundTaskState;
  bidSectionExtractionStatus: BidSectionExtractionStatus;
  bidSectionExtractionError?: string;
  selectedSectionTitle?: string;
  tasks: BidAnalysisTasks;
  task?: BackgroundTaskState;
  progress: number;
  darkBidMode?: 'bright' | 'dark' | null;
  hasGeneratedOutline: boolean;
  onProgressChange: (progress: number) => void;
  onConfigSaved: (state: TechnicalPlanState) => void;
}

const modeOptions: Array<{ id: 'key' | 'full'; title: string; badge: string }> = [
  {
    id: 'key',
    title: '只解析关键项',
    badge: '默认',
  },
  {
    id: 'full',
    title: '完整解析',
    badge: '更多 Token',
  },
];

const GROUP_ORDER = ['关键项', '采购与响应', '投标流程', '评审要求', '主体与合同'];
const DIALOG_ACTIONS_CLASS = 'flex shrink-0 flex-wrap justify-end gap-2.5';
const SECTION_MODE_CARD_CLASS = 'fixed left-1/2 top-1/2 z-[101] flex max-h-[min(720px,calc(100vh_-_40px))] w-[min(560px,100%)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg focus:outline-none';
const SECTION_MODE_TITLE_CLASS = 'm-0 shrink-0 text-[22px] font-semibold tracking-[-0.02em] text-ink';
const SECTION_MODE_DESCRIPTION_CLASS = 'm-0 min-h-0 flex-1 overflow-auto leading-[1.7] text-ink-secondary';

function groupOrderKey(groupName: string): string {
  const idx = GROUP_ORDER.indexOf(groupName);
  return idx === -1 ? `~${groupName}` : String(idx).padStart(2, '0');
}

interface BidTaskSelection {
  allIds: string[];
  requiredIds: string[];
  requiredIdSet: Set<string>;
}

function getModeLabel(mode: BidAnalysisMode) {
  if (mode === 'full') return '完整解析';
  if (mode === 'custom') return '自定义解析';
  return '只解析关键项';
}

const statusLabel: Record<BidAnalysisTaskState['status'], string> = {
  idle: '待解析',
  running: '解析中',
  success: '已完成',
  error: '失败',
};

const taskStatusEmClass: Record<BidAnalysisTaskState['status'], string> = {
  idle: 'text-ink-muted',
  running: 'text-brand',
  success: 'text-[var(--status-success)]',
  error: 'text-[var(--status-danger)]',
};

const taskStatusBadgeClass: Record<BidAnalysisTaskState['status'], string> = {
  idle: 'bg-line text-ink-muted',
  running: 'bg-brand-subtle text-brand',
  success: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  error: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
};

const jsonFieldLabels: Record<string, string> = {
  project_name: '项目名称',
  project_number: '项目编号',
  project_type: '项目类型',
  project_budget: '项目预算',
  project_address: '项目地址',
  company_name: '公司名称',
  address: '地址',
  contact_person: '联系人',
  contact_phone: '联系电话',
  email: '联系邮箱',
  bank_account_name: '银行账户名称',
  bank_account_number: '银行账户账号',
  bank_account_address: '银行账户开户行',
  bank_account_address_detail: '银行账户开户行地址',
  bid_announcement_time: '招标公告发布日期',
  bid_file_get_way: '招标文件获取方式',
  bid_file_price: '招标文件售价',
  get_bid_file_time: '获取招标文件时间',
  bid_document_submission_location: '投标文件提交地点',
  bid_submission_deadline: '投标截止时间',
  bid_opening_time: '开标时间',
  bid_opening_address: '开标地点',
  other_notes: '其他注意事项',
  bidding_deposit: '投标保证金',
  payment_method: '缴纳方式',
  due_date: '截止日期',
  refund_conditions: '退还条件',
  non_refundable_conditions: '不予退还的情形',
  time_place: '时间地点',
  part_req: '参与要求',
  invalid_bid: '无效标认定',
  objection: '异议处理',
  bid_process: '开标流程',
  committee: '评标委员会组成',
  duties: '评标委员会职责',
  scoring: '评分构成',
  method: '评标方法类型',
  principles: '评标原则和方法细节',
  others: '其他信息',
  bid_notice: '中标公示',
  contract_sign: '合同签订',
  performance_bond: '履约保证金',
  contract_text: '合同文本',
  breach_termination: '违约解除',
  force_majeure: '不可抗力',
  contract_termination: '合同终止',
  dispute_resolution: '争议解决',
  implementation_period: '实施周期/工期/交付期限',
  delivery_scope: '交付范围',
  delivery_location: '交付/实施地点',
  acceptance_requirements: '验收要求',
  warranty_period: '质保期',
  after_sales_service: '售后服务要求',
  response_time: '响应时限',
  training_requirements: '培训要求',
  documentation_requirements: '资料/文档交付要求',
};

function tryParseJsonObject(content: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(content);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function formatJsonValue(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '没有提及';
  }

  if (typeof value === 'object') {
    return JSON.stringify(value, null, 2);
  }

  return String(value);
}

function JsonResultTable({ content }: { content: string }) {
  const data = tryParseJsonObject(content);

  if (!data) {
    return (
      <MarkdownFullscreenViewer className="markdown-viewer min-h-0 max-h-none overflow-auto px-6 pb-7 pt-[22px] max-[1100px]:max-h-[520px]" title="JSON 内容全屏预览">
        <MarkdownRenderer>
          {`\`\`\`json\n${content}\n\`\`\``}
        </MarkdownRenderer>
      </MarkdownFullscreenViewer>
    );
  }

  return (
    <div className="min-h-0 max-h-none overflow-auto bg-surface px-6 pb-7 pt-[22px] max-[1100px]:max-h-[520px]">
      <table className="w-full overflow-hidden border-separate border-spacing-0 rounded-lg border border-line bg-surface text-ink">
        <tbody>
          {Object.entries(data).map(([key, value], index) => (
            <tr key={key}>
              <th className={`w-[190px] border-r border-line bg-brand-subtle px-4 py-[15px] text-left align-top font-extrabold leading-[1.65] text-ink-secondary ${index > 0 ? 'border-t' : ''}`}>{jsonFieldLabels[key] || key}</th>
              <td className={`whitespace-pre-wrap px-4 py-[15px] text-left align-top leading-[1.65] text-ink ${index > 0 ? 'border-t border-line' : ''}`}>{formatJsonValue(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BidAnalysisPage({
  hasTenderFile,
  mode,
  selectedTaskIds,
  bidSectionMode,
  bidSectionAutoEnabled,
  bidSectionAutoMode,
  bidSections,
  bidSectionExtractionTask,
  bidSectionExtractionStatus,
  bidSectionExtractionError,
  selectedSectionTitle,
  tasks,
  task,
  progress,
  darkBidMode,
  hasGeneratedOutline,
  onProgressChange,
  onConfigSaved,
}: BidAnalysisPageProps) {
  const { tasks: catalogTasks } = useBidAnalysisCatalog();

  const selection = useMemo<BidTaskSelection>(() => {
    const allIds = catalogTasks.map((task) => task.id);
    const requiredIds = catalogTasks.filter((task) => task.required).map((task) => task.id);
    return { allIds, requiredIds, requiredIdSet: new Set(requiredIds) };
  }, [catalogTasks]);

  // 选中态归一/模式推导：闭包捕获 selection（DB 目录驱动），取代旧的模块级常量。
  const normalizeSelectedTaskIds = (taskIds: string[]) => {
    const requestedIds = new Set(taskIds);
    return selection.allIds.filter((taskId) => selection.requiredIdSet.has(taskId) || requestedIds.has(taskId));
  };

  const getSelectedTaskIdsForMode = (nextMode: BidAnalysisMode, taskIds: string[]) => {
    if (nextMode === 'full') return selection.allIds;
    if (nextMode === 'custom') return normalizeSelectedTaskIds(taskIds);
    return selection.requiredIds;
  };

  const getModeForSelection = (taskIds: string[]): BidAnalysisMode => {
    const selectedIds = normalizeSelectedTaskIds(taskIds);
    if (selection.allIds.length > 0 && selectedIds.length === selection.allIds.length) return 'full';
    if (selectedIds.some((taskId) => !selection.requiredIdSet.has(taskId))) return 'custom';
    return 'key';
  };

  const [running, setRunning] = useState(false);
  const [fullRerunLocked, setFullRerunLocked] = useState(false);
  const [fullRerunSeenRunning, setFullRerunSeenRunning] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState('projectOverview');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftSelectedTaskIds, setDraftSelectedTaskIds] = useState<string[]>(() => getSelectedTaskIdsForMode(mode, selectedTaskIds));
  const savedBidSectionChoice: BidSectionChoice = bidSectionAutoEnabled ? 'auto' : bidSectionMode;
  const [draftBidSectionMode, setDraftBidSectionMode] = useState<BidSectionChoice>(savedBidSectionChoice);
  const [sectionSelectorOpen, setSectionSelectorOpen] = useState(false);
  const [selectingSection, setSelectingSection] = useState(false);
  const [sectionModeWarning, setSectionModeWarning] = useState<{
    type: 'single-suspected-multiple' | 'multiple-not-detected';
    taskIds?: string[];
    nextTaskIds: string[];
  } | null>(null);
  const [progressCollapsed, setProgressCollapsed] = useState(false);
  const { showToast } = useToast();
  const { confirmAsync: confirmWipeAction, dialogElement: wipeConfirmDialog } = useConfirmAction();
  const effectiveSelectedTaskIds = useMemo(
    () => getSelectedTaskIdsForMode(mode, selectedTaskIds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection, mode, selectedTaskIds],
  );
  const selectedTasks = useMemo(() => {
    const selectedIdSet = new Set(effectiveSelectedTaskIds);
    return catalogTasks.filter((task) => selectedIdSet.has(task.id));
  }, [catalogTasks, effectiveSelectedTaskIds]);
  const requiredTasks = useMemo(() => catalogTasks.filter((task) => task.required), [catalogTasks]);
  // 侧栏分组按 groupName 动态聚合（DB 驱动），自定义项落到其 groupName 或「其他」。
  const sidebarGroups = useMemo(() => {
    const selectedIdSet = new Set(effectiveSelectedTaskIds);
    const selected = catalogTasks.filter((task) => selectedIdSet.has(task.id));
    const map = new Map<string, BidAnalysisCatalogTask[]>();
    for (const task of selected) {
      const name = task.groupName || '其他';
      const list = map.get(name);
      if (list) list.push(task);
      else map.set(name, [task]);
    }
    return Array.from(map.entries())
      .map(([name, items]) => ({ name, items }))
      .sort((a, b) => groupOrderKey(a.name).localeCompare(groupOrderKey(b.name)));
  }, [catalogTasks, effectiveSelectedTaskIds]);
  const visibleSelectedTaskId = selectedTasks.some((task) => task.id === selectedTaskId)
    ? selectedTaskId
    : selectedTasks[0]?.id || 'projectOverview';
  const activeTask = selectedTasks.find((task) => task.id === visibleSelectedTaskId) || selectedTasks[0];
  const activeTaskState = activeTask ? tasks[activeTask.id] : undefined;
  const activeTaskStatus = activeTaskState?.status || 'idle';
  const activeTaskContent = activeTaskState?.content || '';
  const failedTaskCount = selectedTasks.filter((task) => tasks[task.id]?.status === 'error').length;
  const doneCount = selectedTasks.filter((task) => {
    const status = tasks[task.id]?.status;
    return status === 'success' || status === 'error';
  }).length;
  const sectionTaskRunning = bidSectionExtractionTask?.status === 'running' || bidSectionExtractionTask?.status === 'pausing';
  const taskRunning = running || fullRerunLocked || sectionTaskRunning || task?.status === 'running';
  const autoSectionReady = !bidSectionAutoEnabled || bidSectionAutoMode === bidSectionMode;
  // 自动判定尚未完成时，失败原因保存在识别任务里；手动多标段仍读识别状态里的错误。
  const sectionError = !autoSectionReady && bidSectionExtractionTask?.status === 'error'
    ? bidSectionExtractionTask.error
    : autoSectionReady && bidSectionMode === 'multiple' && bidSectionExtractionStatus === 'error' && !sectionTaskRunning
      ? bidSectionExtractionError
      : undefined;
  const requiredDone = requiredTasks.every((task) => tasks[task.id]?.status === 'success' && String(tasks[task.id]?.content || '').trim());
  const isPromptCacheOptimizing = taskRunning
    && selectedTasks.length > 1
    && selectedTasks.some((task) => task.id === 'projectOverview')
    && tasks.projectOverview?.status === 'running'
    && doneCount === 0;
  const progressMessage = isPromptCacheOptimizing
    ? '正在优化提示词缓存'
    : requiredDone && taskRunning
      ? '关键项已解析完成，等待当前解析任务结束后进入下一步。'
      : requiredDone ? '招标文件解析任务已结束，可以进入下一步。' : '等待项目概述、技术评分、项目信息、甲方信息和交货服务要求解析成功。';
  const bidSectionConfigLabel = bidSectionMode === 'multiple'
    ? selectedSectionTitle ? `多标段 · ${selectedSectionTitle}` : '多标段 · 待选择'
    : '单标段';
  const scopeLabel = bidSectionAutoEnabled
    ? autoSectionReady ? `自动识别 · ${bidSectionConfigLabel}` : '自动识别标段'
    : bidSectionConfigLabel;
  const configLabel = `${scopeLabel} · ${getModeLabel(mode)}`;

  const syncProgressForSelection = (nextTaskIds: string[]) => {
    const selectedIdSet = new Set(normalizeSelectedTaskIds(nextTaskIds));
    const nextTasks = catalogTasks.filter((task) => selectedIdSet.has(task.id));
    const nextDoneCount = nextTasks.filter((task) => {
      const status = tasks[task.id]?.status;
      return status === 'success' || status === 'error';
    }).length;
    onProgressChange(Math.round((nextDoneCount / nextTasks.length) * 100));
  };

  useEffect(() => {
    if (!fullRerunLocked) {
      return;
    }

    if (task?.status === 'running') {
      setFullRerunSeenRunning(true);
      return;
    }

    if (fullRerunSeenRunning && task?.status) {
      setFullRerunLocked(false);
      setFullRerunSeenRunning(false);
    }
  }, [fullRerunLocked, fullRerunSeenRunning, task?.status]);

  useEffect(() => {
    setDraftBidSectionMode(savedBidSectionChoice);
  }, [savedBidSectionChoice]);

  useEffect(() => {
    if (autoSectionReady && bidSectionMode === 'multiple' && bidSectionExtractionStatus === 'success' && bidSections.length >= 2 && !selectedSectionTitle && !sectionTaskRunning) {
      setSectionSelectorOpen(true);
    }
  }, [autoSectionReady, bidSectionMode, bidSectionExtractionStatus, bidSections.length, selectedSectionTitle, sectionTaskRunning]);

  useEffect(() => {
    if (!settingsOpen) {
      return;
    }

    setDraftSelectedTaskIds(effectiveSelectedTaskIds);
    setDraftBidSectionMode(savedBidSectionChoice);
  }, [savedBidSectionChoice, effectiveSelectedTaskIds, settingsOpen]);

  const openSettingsDialog = () => {
    if (taskRunning) {
      showToast('招标文件解析任务正在运行，请等待任务结束后再调整配置', 'info');
      return;
    }
    setDraftSelectedTaskIds(effectiveSelectedTaskIds);
    setDraftBidSectionMode(savedBidSectionChoice);
    setSettingsOpen(true);
  };

  // 保存解析项与投标范围偏好；自动模式只保存开关，不直接替换当前生效模式（等后台判定）。
  const saveConfig = async (nextTaskIds = draftSelectedTaskIds, closeDialog = true, sectionChoice: BidSectionChoice = draftBidSectionMode) => {
    const normalizedTaskIds = normalizeSelectedTaskIds(nextTaskIds);
    const nextMode = getModeForSelection(normalizedTaskIds);
    const saved = await window.yibiao?.technicalPlan.saveBidAnalysisConfig({
      mode: nextMode,
      selectedTaskIds: normalizedTaskIds,
      bidSectionAutoEnabled: sectionChoice === 'auto',
      ...(sectionChoice === 'auto' ? {} : { bidSectionMode: sectionChoice }),
    });
    if (saved) {
      onConfigSaved(saved);
    }
    syncProgressForSelection(normalizedTaskIds);
    if (closeDialog) {
      setSettingsOpen(false);
      showToast('招标文件解析配置已保存', 'success');
    }
    return { mode: nextMode, selectedTaskIds: normalizedTaskIds };
  };

  // 只提交一次解析请求；自动判定、标段提取、等待选段与续接解析由后台任务服务统一处理。
  const startAnalysis = async (
    taskIds?: string[],
    nextTaskIds = draftSelectedTaskIds,
    sectionChoice: BidSectionChoice = draftBidSectionMode,
    options: { skipCheck?: boolean } = {},
  ) => {
    if (!hasTenderFile) {
      showToast('请先上传招标文件', 'info');
      return;
    }

    const normalizedTaskIds = normalizeSelectedTaskIds(nextTaskIds);

    // 手动单/多标段仍用确定性正则做一次提醒；自动模式由 AI 判定，不再提前弹窗。
    if (!options.skipCheck && sectionChoice !== 'auto') {
      try {
        const detection = await window.yibiao?.technicalPlan.checkBidSections();
        if (sectionChoice === 'single' && detection?.hasMultiple) {
          setSectionModeWarning({ type: 'single-suspected-multiple', taskIds, nextTaskIds: normalizedTaskIds });
          return;
        }
        if (sectionChoice === 'multiple' && detection && !detection.hasMultiple) {
          setSectionModeWarning({ type: 'multiple-not-detected', taskIds, nextTaskIds: normalizedTaskIds });
          return;
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : '标段校验失败', 'error');
        return;
      }
    }

    const nextSelectedIdSet = new Set(normalizedTaskIds);
    const nextSelectedTasks = catalogTasks.filter((task) => nextSelectedIdSet.has(task.id));
    const retryTask = taskIds?.length === 1 ? nextSelectedTasks.find((task) => task.id === taskIds[0]) : undefined;
    const forceRerun = !taskIds?.length && nextSelectedTasks.length > 0 && nextSelectedTasks.every((task) => tasks[task.id]?.status === 'success');

    try {
      setRunning(true);
      const configState = await saveConfig(normalizedTaskIds, false, sectionChoice);
      const result = await window.yibiao?.tasks.startBidAnalysis({
        mode: configState.mode,
        selected_task_ids: configState.selectedTaskIds,
        task_ids: taskIds,
        force_rerun: forceRerun,
      });
      if (!result) throw new Error('解析接口未就绪');
      setSettingsOpen(false);
      if (result.phase === 'waiting-selection') {
        setSectionSelectorOpen(true);
      } else if (result.phase === 'preparing') {
        showToast('标段识别任务已在后台启动', 'success');
      } else {
        if (forceRerun) {
          setFullRerunSeenRunning(false);
          setFullRerunLocked(true);
        }
        showToast(retryTask ? `${retryTask.label}重新解析任务已在后台启动` : '招标文件解析任务已在后台启动', 'success');
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动解析任务失败', 'error');
    } finally {
      setRunning(false);
    }
  };

  const retryActiveTask = () => {
    if (!activeTask || activeTaskStatus !== 'error') {
      showToast('当前解析项没有失败，无需单独重试', 'info');
      return;
    }

    void startAnalysis([activeTask.id], effectiveSelectedTaskIds, savedBidSectionChoice);
  };

  const continueFromSectionModeWarning = (nextBidSectionMode: BidSectionMode) => {
    if (!sectionModeWarning) return;
    const pending = sectionModeWarning;
    setSectionModeWarning(null);
    setDraftBidSectionMode(nextBidSectionMode);
    void startAnalysis(pending.taskIds, pending.nextTaskIds, nextBidSectionMode, { skipCheck: true });
  };

  // 单独识别清单，不续接招标解析；保存当前投标范围选择（含自动模式开关）。
  const startSectionExtractionOnly = async () => {
    if (!hasTenderFile) {
      showToast('请先上传招标文件', 'info');
      return;
    }
    try {
      await saveConfig(draftSelectedTaskIds, false);
      setSettingsOpen(false);
      await window.yibiao?.tasks.startBidSectionExtraction({});
      showToast('多标段识别任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动多标段识别失败', 'error');
    }
  };

  const handleSectionSelect = async (sectionId: string) => {
    if (hasGeneratedOutline) {
      const ok = await confirmWipeAction({
        title: '切换投标范围将清空现有进度',
        description: '切换投标范围会清除已生成的目录与全部正文，并重置到招标文件解析步骤。此操作不可撤销。是否继续？',
        confirmText: '确认切换',
      });
      if (!ok) {
        return;
      }
    }
    const selectedSection = bidSections.find((section) => section.id === sectionId);
    if (!selectedSection) {
      showToast('未找到选择的投标范围', 'error');
      return;
    }
    try {
      setSelectingSection(true);
      const result = await window.yibiao?.technicalPlan.selectBidSection(selectedSection);
      if (!result?.success || !result.state) {
        showToast(result?.message || '投标范围选择失败', 'error');
        return;
      }
      onConfigSaved(result.state);
      setSectionSelectorOpen(false);
      showToast(result.message || '已选择投标范围', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '投标范围选择失败', 'error');
    } finally {
      setSelectingSection(false);
    }
  };

  // 显式取消选段时丢弃后台暂存的续接解析请求（切换步骤不调用）。
  const handleSectionCancel = async () => {
    try {
      await window.yibiao?.tasks.cancelPendingBidAnalysis();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '取消待解析请求失败', 'error');
    }
    setSectionSelectorOpen(false);
  };

  const toggleDraftTask = (taskId: string) => {
    if (selection.requiredIdSet.has(taskId) || taskRunning) {
      return;
    }

    setDraftSelectedTaskIds((prev) => {
      const selectedSet = new Set(normalizeSelectedTaskIds(prev));
      if (selectedSet.has(taskId)) {
        selectedSet.delete(taskId);
      } else {
        selectedSet.add(taskId);
      }
      return selection.allIds.filter((id) => selectedSet.has(id));
    });
  };

  const selectPreset = (preset: 'key' | 'full') => {
    setDraftSelectedTaskIds(preset === 'full' ? selection.allIds : selection.requiredIds);
  };

  const openSectionSelectorFromConfig = async () => {
    try {
      await saveConfig(draftSelectedTaskIds, false);
      setSettingsOpen(false);
      setSectionSelectorOpen(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '打开标段选择失败', 'error');
    }
  };

  const copyActiveResult = async () => {
    if (!activeTaskContent) {
      showToast('当前没有可复制的解析结果', 'info');
      return;
    }

    await navigator.clipboard.writeText(activeTaskContent);
    showToast('解析结果已复制', 'success');
  };

  const requireSectionModeChangeConfirm = async (): Promise<boolean> => {
    // 自动模式只保存开关，实际模式由后台判定；只有手动切换单/多标段才提示清空进度。
    if (draftBidSectionMode === 'auto' || draftBidSectionMode === bidSectionMode || !hasGeneratedOutline) {
      return true;
    }
    return confirmWipeAction({
      title: '切换投标范围将清空现有进度',
      description: '切换投标范围会清除已生成的目录与全部正文，并重置到招标文件解析步骤。此操作不可撤销。是否继续？',
      confirmText: '确认切换',
    });
  };

  const renderConfigTask = (definition: BidAnalysisCatalogTask) => {
    const selected = normalizeSelectedTaskIds(draftSelectedTaskIds).includes(definition.id);
    const required = definition.required;

    return (
      <label className={`relative grid min-h-12 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-[9px] rounded-lg border px-3 py-2.5 transition-colors ${selected ? 'border-brand/30 bg-surface shadow-sm' : 'border-line bg-surface-subtle'} ${required ? 'cursor-default' : selected ? '' : 'hover:border-brand-subtle hover:bg-surface'}`} key={definition.id}>
        <input
          type="checkbox"
          className="m-0 h-[18px] w-[18px] accent-brand disabled:cursor-not-allowed"
          checked={selected}
          disabled={required || taskRunning}
          onChange={() => toggleDraftTask(definition.id)}
        />
        <span className="min-w-0">
          <strong className="block overflow-hidden text-ellipsis whitespace-nowrap text-sm text-ink">{definition.label}</strong>
        </span>
        {required && <em className="rounded-full bg-brand-subtle px-[7px] py-[3px] text-xs font-extrabold not-italic text-brand">必选</em>}
      </label>
    );
  };

  const draftMode = getModeForSelection(draftSelectedTaskIds);
  const draftSelectedCount = normalizeSelectedTaskIds(draftSelectedTaskIds).length;
  const hasExtractedBidSections = bidSectionExtractionStatus === 'success' && bidSections.length >= 2;
  const bidSectionActionLabel = sectionTaskRunning
    ? '识别中...'
    : hasExtractedBidSections
      ? selectedSectionTitle ? '更换' : '选择标段'
      : bidSectionExtractionStatus === 'error' ? '重新识别标段' : '识别标段';

  return (
    <div className="grid h-full min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden">
      <Card className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-[18px] px-6 py-[22px] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch">
        <div>
          <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">STEP 02</span>
          <strong className="mb-[5px] mt-[7px] block text-2xl font-bold tracking-[-0.025em] text-ink">招标文件解析</strong>
          <p className="m-0 text-ink-secondary">并发解析招标文件，全部选中解析项结束后进入目录生成。</p>
        </div>
        {darkBidMode && (
          <span className={`inline-flex items-center rounded-full px-3 py-[9px] text-[13px] font-extrabold ${darkBidMode === 'dark' ? 'border border-brand/25 bg-brand-subtle text-brand' : 'border border-[var(--status-info)]/20 bg-[var(--status-info-bg)] text-brand'}`} title="AI 根据当前投标范围招标文件识别">
            {darkBidMode === 'dark' ? '暗标' : '明标'}
          </span>
        )}
        <div className="inline-flex items-center gap-2 justify-self-end rounded-full border border-brand-subtle bg-brand-subtle px-3 py-[9px] text-ink-secondary max-[1100px]:justify-self-start" title="当前解析配置">
          <span className="text-[13px] font-extrabold text-brand">{configLabel}</span>
          <small className="text-xs font-extrabold text-ink-muted">{selectedTasks.length} 项</small>
        </div>
        <div className="flex items-center gap-2.5 max-[1100px]:items-stretch max-[1100px]:justify-start">
          <Button
            variant="secondary"
            size="icon"
            className="h-[42px] w-[42px] rounded-lg border-brand-subtle bg-brand-subtle p-0 text-brand hover:border-brand/30 hover:bg-brand-subtle [&_svg]:h-5 [&_svg]:w-5 [&_svg]:stroke-[1.8]"
            onClick={openSettingsDialog}
            disabled={taskRunning}
            aria-label="打开招标文件解析配置"
            title="招标文件解析配置"
          >
            <SettingsIcon aria-hidden="true" />
          </Button>
          <Button size="lg" onClick={openSettingsDialog} disabled={taskRunning}>
            {sectionTaskRunning ? '识别中...' : taskRunning ? '解析中...' : failedTaskCount > 0 ? `重试失败项(${failedTaskCount})` : progress > 0 ? '重新解析' : '开始解析'}
          </Button>
        </div>
      </Card>

      <Card className="grid min-h-0 grid-cols-[330px_minmax(0,1fr)] overflow-hidden max-[1100px]:grid-cols-1">
        <aside className="grid min-h-0 min-w-0 grid-rows-[auto_auto_minmax(0,1fr)] overflow-hidden border-r border-line bg-surface max-[1100px]:border-b max-[1100px]:border-r-0 max-[1100px]:border-line" aria-label="解析任务列表">
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-[18px]">
            <strong className="text-[18px] text-ink">核心信息</strong>
            <span className="text-[13px] text-ink-muted">{doneCount}/{selectedTasks.length} 项</span>
          </div>
          <div className={`grid border-b border-line px-3.5 py-3 ${progressCollapsed ? 'gap-0' : 'gap-2.5'}`}>
            <button type="button" className="group grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 border-0 bg-transparent p-0 text-left" onClick={() => setProgressCollapsed((prev) => !prev)} aria-expanded={!progressCollapsed}>
              <span className="text-[13px] font-extrabold text-ink-secondary">解析进度</span>
              <strong className="text-sm font-bold text-brand">{doneCount}/{selectedTasks.length}</strong>
              <em className="rounded-full bg-line px-2 py-1 text-xs font-extrabold not-italic text-ink-muted group-hover:bg-brand-subtle group-hover:text-brand">{progressCollapsed ? '展开' : '折叠'}</em>
            </button>
            {(!progressCollapsed || sectionError) && (
              <div className="grid gap-2">
                <div className="relative h-2.5 overflow-hidden rounded-full bg-brand-subtle" aria-label={`解析进度 ${progress}%`}>
                  <span className="block h-full rounded-[inherit] bg-surface transition-[width] duration-[180ms]" style={{ width: `${progress}%` }} />
                </div>
                {sectionError ? <small role="alert" className="m-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]">标段识别失败：{sectionError}</small> : <p className="m-0 text-xs leading-[1.55] text-ink-muted">{progressMessage}</p>}
              </div>
            )}
          </div>
          <div className="grid min-h-0 content-start gap-[18px] overflow-auto p-4 [scrollbar-gutter:stable] max-[1100px]:max-h-[520px]">
            {sidebarGroups.map((group) => {
              const groupTasks = group.items;
              if (!groupTasks.length) {
                return null;
              }

              return (
                <div className="grid gap-2" key={group.name}>
                  <span className="px-2 text-xs font-extrabold text-ink-muted">{group.name}</span>
                  {groupTasks.map((task) => {
                    const status = tasks[task.id]?.status || 'idle';
                    const content = tasks[task.id]?.content || '';
                    const isActiveTask = visibleSelectedTaskId === task.id;

                    return (
                      <button
                        type="button"
                        className={`relative grid gap-[5px] rounded-lg border py-[13px] pl-3.5 pr-[70px] text-left transition-colors hover:border-brand-subtle hover:bg-surface hover:shadow-sm ${isActiveTask ? "border-brand-subtle bg-surface shadow-sm before:absolute before:inset-y-3.5 before:left-0 before:w-1 before:rounded-full before:bg-brand before:content-['']" : 'border-transparent bg-transparent'}`}
                        key={task.id}
                        onClick={() => setSelectedTaskId(task.id)}
                      >
                        <strong className="text-sm text-ink">{task.label}</strong>
                        <small className="overflow-hidden text-ellipsis whitespace-nowrap text-xs text-ink-muted">{content ? `${content.length} 字` : task.description}</small>
                        <em className={`absolute right-3 top-[13px] text-xs font-extrabold not-italic ${taskStatusEmClass[status]}`}>{statusLabel[status]}</em>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </aside>

        <article className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
          <div className="flex items-start justify-between gap-[18px] border-b border-line px-6 py-5 max-[860px]:flex-col">
            <div>
              <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">解析结果</span>
              <strong className="my-[7px] block text-[22px] font-bold tracking-[-0.02em] text-ink">{activeTask?.label || '解析结果'}</strong>
              <p className="m-0 leading-[1.65] text-ink-secondary">{activeTask?.description || '选择左侧任务查看解析结果。'}</p>
            </div>
            <div className="flex flex-none items-center gap-2.5">
              <span className={`flex-none rounded-full px-2.5 py-1.5 text-xs font-extrabold transition-colors ${taskStatusBadgeClass[activeTaskStatus]}`}>{statusLabel[activeTaskStatus]}</span>
              {activeTaskStatus === 'error' && (
                <Button variant="secondary" size="lg" onClick={retryActiveTask} disabled={taskRunning || !hasTenderFile}>重新解析此项</Button>
              )}
              <Button variant="secondary" size="lg" onClick={copyActiveResult} disabled={!activeTaskContent}>复制</Button>
            </div>
          </div>

          {activeTaskContent ? (
            activeTask?.output === 'json' ? (
              <JsonResultTable content={activeTaskContent} />
            ) : (
              <MarkdownFullscreenViewer className="markdown-viewer min-h-0 max-h-none overflow-auto px-6 pb-7 pt-[22px] max-[1100px]:max-h-[520px]" title={`${activeTask?.label || '解析结果'}全屏预览`}>
                <MarkdownRenderer>
                  {activeTaskContent}
                </MarkdownRenderer>
              </MarkdownFullscreenViewer>
            )
          ) : (
            <div className="markdown-empty-state min-h-0 overflow-auto">
              <strong>{activeTaskStatus === 'error' ? activeTaskState?.error || '解析失败' : '等待解析结果'}</strong>
              <p>{activeTaskStatus === 'idle' ? '点击开始解析后，左侧任务会并发运行；选择任一任务查看实时输出。' : '正在等待模型返回内容。'}</p>
            </div>
          )}
        </article>
      </Card>

      <Dialog.Root open={settingsOpen} onOpenChange={setSettingsOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] grid max-h-[min(720px,calc(100vh_-_40px))] w-[min(760px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_minmax(0,1fr)_auto] gap-3.5 overflow-hidden rounded-lg border border-line bg-surface p-[22px] shadow-lg max-[860px]:max-h-[calc(100vh_-_28px)] max-[860px]:w-[calc(100vw_-_28px)] max-[860px]:p-5">
            <Dialog.Title className="sr-only">招标文件解析配置</Dialog.Title>
            <Dialog.Description className="sr-only">选择本次招标文件需要解析的项目。</Dialog.Description>

            <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 max-[1100px]:grid-cols-1">
              <div>
                <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">解析配置</span>
                <strong className="mb-0 mt-[5px] block text-[21px] font-bold tracking-[-0.02em] text-ink">招标文件解析配置</strong>
              </div>
            </header>

            <div className="grid min-h-0 gap-3.5 overflow-auto pr-1 [scrollbar-gutter:stable]">
              <section className="grid min-h-0 gap-2">
                <div className="flex items-center justify-between gap-3 px-0.5">
                  <strong className="text-[15px] text-ink">投标范围</strong>
                  <span className="text-[13px] text-ink-muted">{draftBidSectionMode === 'auto' ? '自动识别标段' : draftBidSectionMode === 'multiple' ? '多标段' : '默认单标段'}</span>
                </div>
                <div className="inline-flex gap-1 rounded-full border border-brand-subtle bg-surface p-[5px] shadow-sm max-[860px]:w-full max-[860px]:overflow-x-auto" role="group" aria-label="投标范围模式">
                  <button
                    type="button"
                    className={`inline-flex min-w-[126px] items-center justify-center gap-2 rounded-full border px-3 py-2 transition-colors enabled:hover:bg-surface-subtle enabled:hover:text-brand disabled:cursor-not-allowed disabled:opacity-[0.68] max-[860px]:min-w-[132px] ${draftBidSectionMode === 'single' ? 'border-transparent bg-surface text-ink shadow-sm' : 'border-transparent bg-transparent text-ink-secondary'}`}
                    onClick={() => setDraftBidSectionMode('single')}
                    disabled={taskRunning}
                  >
                    <span className="font-extrabold">单标段</span>
                    <small className="text-xs font-extrabold opacity-[0.82]">默认</small>
                  </button>
                  <button
                    type="button"
                    className={`inline-flex min-w-[126px] items-center justify-center gap-2 rounded-full border px-3 py-2 transition-colors enabled:hover:bg-surface-subtle enabled:hover:text-brand disabled:cursor-not-allowed disabled:opacity-[0.68] max-[860px]:min-w-[132px] ${draftBidSectionMode === 'multiple' ? 'border-transparent bg-surface text-ink shadow-sm' : 'border-transparent bg-transparent text-ink-secondary'}`}
                    onClick={() => setDraftBidSectionMode('multiple')}
                    disabled={taskRunning}
                  >
                    <span className="font-extrabold">多标段</span>
                    <small className="text-xs font-extrabold opacity-[0.82]">AI 识别</small>
                  </button>
                  <button
                    type="button"
                    className={`inline-flex min-w-[126px] items-center justify-center gap-2 rounded-full border px-3 py-2 transition-colors enabled:hover:bg-surface-subtle enabled:hover:text-brand disabled:cursor-not-allowed disabled:opacity-[0.68] max-[860px]:min-w-[132px] ${draftBidSectionMode === 'auto' ? 'border-transparent bg-surface text-ink shadow-sm' : 'border-transparent bg-transparent text-ink-secondary'}`}
                    onClick={() => setDraftBidSectionMode('auto')}
                    disabled={taskRunning}
                  >
                    <span className="font-extrabold">自动识别标段</span>
                  </button>
                </div>
                {(draftBidSectionMode === 'multiple' || (draftBidSectionMode === 'auto' && bidSectionAutoMode === 'multiple' && bidSectionMode === 'multiple')) && (
                  <div className="flex min-h-[34px] flex-wrap items-center gap-2">
                    {selectedSectionTitle && (
                      <>
                        <span className="text-[13px] font-bold text-ink-secondary">当前选择的标段</span>
                        <span className="inline-flex max-w-[260px] items-center overflow-hidden text-ellipsis whitespace-nowrap rounded-full border border-brand-subtle bg-surface px-[11px] py-[5px] text-[13px] font-extrabold text-brand">{selectedSectionTitle}</span>
                      </>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      className="min-h-8 px-[13px]"
                      onClick={() => {
                        if (hasExtractedBidSections) {
                          void openSectionSelectorFromConfig();
                          return;
                        }
                        void startSectionExtractionOnly();
                      }}
                      disabled={!hasTenderFile || taskRunning}
                    >
                      {bidSectionActionLabel}
                    </Button>
                  </div>
                )}
              </section>

              <section className="grid min-h-0 gap-2">
                <div className="flex items-center justify-between gap-3 px-0.5">
                  <strong className="text-[15px] text-ink">解析范围</strong>
                  <span className="text-[13px] text-ink-muted">{getModeLabel(draftMode)}</span>
                </div>
                <div className="inline-flex gap-1 rounded-full border border-brand-subtle bg-surface p-[5px] shadow-sm max-[860px]:w-full max-[860px]:overflow-x-auto" role="group" aria-label="快速选择解析项">
                  {modeOptions.map((option) => (
                    <button
                      type="button"
                      className={`inline-flex min-w-[126px] items-center justify-center gap-2 rounded-full border px-3 py-2 transition-colors enabled:hover:bg-surface-subtle enabled:hover:text-brand disabled:cursor-not-allowed disabled:opacity-[0.68] max-[860px]:min-w-[132px] ${draftMode === option.id ? 'border-transparent bg-surface text-ink shadow-sm' : 'border-transparent bg-transparent text-ink-secondary'}`}
                      key={option.id}
                      onClick={() => selectPreset(option.id)}
                      disabled={taskRunning}
                    >
                      <span className="font-extrabold">{option.title}</span>
                      <small className="text-xs font-extrabold opacity-[0.82]">{option.badge}</small>
                    </button>
                  ))}
                </div>
              </section>

              <section className="grid min-h-0 gap-2">
                <div className="flex items-center justify-between gap-3 px-0.5">
                  <strong className="text-[15px] text-ink">关键项</strong>
                  <span className="text-[13px] text-ink-muted">{selection.requiredIds.length} 项必选</span>
                </div>
                <div className="grid grid-cols-3 gap-2 max-[860px]:grid-cols-2">
                  {catalogTasks.filter((definition) => definition.required).map(renderConfigTask)}
                </div>
              </section>

              <section className="grid min-h-0 gap-2">
                <div className="flex items-center justify-between gap-3 px-0.5">
                  <strong className="text-[15px] text-ink">其他项</strong>
                  <span className="text-[13px] text-ink-muted">当前共选择 {draftSelectedCount} 项</span>
                </div>
                <div className="grid grid-cols-3 gap-2 max-[860px]:grid-cols-2">
                  {catalogTasks.filter((definition) => !definition.required).map(renderConfigTask)}
                </div>
              </section>
            </div>

            <div className={`${DIALOG_ACTIONS_CLASS} pt-0.5 max-[860px]:flex-wrap`}>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg">取消</Button>
              </Dialog.Close>
              <Button
                variant="secondary"
                size="lg"
                onClick={() => {
                  void requireSectionModeChangeConfirm().then((ok) => {
                    if (!ok) return;
                    void saveConfig().catch((error) => showToast(error instanceof Error ? error.message : '保存解析配置失败', 'error'));
                  });
                }}
                disabled={taskRunning}
              >
                保存配置
              </Button>
              <Button
                size="lg"
                onClick={() => {
                  void requireSectionModeChangeConfirm().then((ok) => {
                    if (ok) void startAnalysis(undefined, draftSelectedTaskIds);
                  });
                }}
                disabled={taskRunning || !hasTenderFile}
              >
                开始解析
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={Boolean(sectionModeWarning)} onOpenChange={(open) => { if (!open) setSectionModeWarning(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={SECTION_MODE_CARD_CLASS}>
            <Dialog.Title className={SECTION_MODE_TITLE_CLASS}>投标范围确认</Dialog.Title>
            <Dialog.Description className={SECTION_MODE_DESCRIPTION_CLASS}>
              {sectionModeWarning?.type === 'single-suspected-multiple'
                ? '系统检测到招标文件疑似包含多个标段，建议切换为多标段解析，先选择本次投标范围后再解析。'
                : '系统没有通过规则检测到明确多标段结构，是否仍继续使用 AI 识别多标段？'}
            </Dialog.Description>
            <div className={DIALOG_ACTIONS_CLASS}>
              {sectionModeWarning?.type === 'single-suspected-multiple' ? (
                <>
                  <Button variant="secondary" size="lg" onClick={() => continueFromSectionModeWarning('single')}>继续单标段</Button>
                  <Button size="lg" onClick={() => continueFromSectionModeWarning('multiple')}>切换多标段</Button>
                </>
              ) : (
                <>
                  <Button variant="secondary" size="lg" onClick={() => continueFromSectionModeWarning('single')}>改为单标段</Button>
                  <Button size="lg" onClick={() => continueFromSectionModeWarning('multiple')}>继续 AI 识别</Button>
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <BidSectionSelectorDialog
        open={sectionSelectorOpen}
        sections={bidSections}
        onSelect={handleSectionSelect}
        onCancel={handleSectionCancel}
        busy={selectingSection}
      />

      {wipeConfirmDialog}
    </div>
  );
}

export default BidAnalysisPage;
