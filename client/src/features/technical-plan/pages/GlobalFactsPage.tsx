import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MarkdownEditor, MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import { Button, buttonVariants, Card } from '../../../shared/ui/primitives';
import type { OutlineData } from '../../../shared/types';
import type { BackgroundTaskState, GlobalFactGroupState } from '../types';
import type { SubjectReplacement } from '../../../shared/api/projects';
import SubjectReplacementCard from './SubjectReplacementCard';
import AiAdjustmentDialog from '../components/AiAdjustmentDialog';
import {
  analyzeSubjectIdentity,
  buildSubjectIdentityReplacements,
  shouldPromptSubjectIdentityConfirmation,
  type SubjectAliasCandidate,
} from '../utils/subjectIdentity';
import { fetchCredentialFacts, useCredentialFacts } from '../../credential-library/api/credentialLibrary';
import { describeAgentV2State } from '../utils/agentV2';

const CREDENTIAL_SECTION_LABELS: Record<string, string> = {
  基本信息: '企业基本信息',
  资质: '企业资质证书',
  员工: '员工档案',
  业绩: '项目业绩',
};

interface GlobalFactsPageProps {
  outlineData: OutlineData | null;
  globalFacts: GlobalFactGroupState[];
  task?: BackgroundTaskState;
  adjustmentTask?: BackgroundTaskState;
  subjectReplacements: SubjectReplacement[];
  bidderName: string;
  bidAnalysisBuyerName?: string;
  tenderMarkdown: string;
  subjectIdentityPromptKey?: string;
  subjectIdentityOpenSignal?: number;
  suppressSubjectIdentityPrompt?: boolean;
  onBidderNameChange: (value: string) => Promise<void> | void;
  onSubjectReplacementsChange: (list: SubjectReplacement[]) => Promise<void> | void;
  onGlobalFactsSaved: (globalFacts: GlobalFactGroupState[]) => Promise<void> | void;
  onTaskStarted: (task: BackgroundTaskState) => void;
  onAdjustmentTaskStarted: (task: BackgroundTaskState) => void;
}

const statusLabels: Record<string, string> = {
  idle: '未开始',
  running: '生成中',
  success: '已完成',
  error: '失败',
};

const statusBadgeClass: Record<string, string> = {
  idle: 'bg-line text-ink-muted',
  running: 'bg-brand-subtle text-brand',
  success: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  error: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
};

function createFactId() {
  const randomId = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `manual_${randomId.replace(/[^a-zA-Z0-9_-]/g, '_')}`.toLowerCase();
}

function formatUpdatedAt(value?: string) {
  if (!value) return '';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false });
}

function getProgress(task: BackgroundTaskState | undefined, hasFacts: boolean) {
  if (task?.status === 'running') return Math.max(5, Math.min(99, task.progress || 5));
  if (task?.status === 'error') return Math.max(0, Math.min(99, task.progress || 0));
  return hasFacts ? 100 : 0;
}

function GlobalFactsPage({
  outlineData,
  globalFacts,
  task,
  adjustmentTask,
  subjectReplacements,
  bidderName,
  bidAnalysisBuyerName,
  tenderMarkdown,
  subjectIdentityPromptKey,
  subjectIdentityOpenSignal = 0,
  suppressSubjectIdentityPrompt = false,
  onBidderNameChange,
  onSubjectReplacementsChange,
  onGlobalFactsSaved,
  onTaskStarted,
  onAdjustmentTaskStarted,
}: GlobalFactsPageProps) {
  const { showToast } = useToast();
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(globalFacts[0]?.id || null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progressCollapsed, setProgressCollapsed] = useState(false);
  const [identityDialogOpen, setIdentityDialogOpen] = useState(false);
  const [adjustmentDialogOpen, setAdjustmentDialogOpen] = useState(false);
  const [identitySaving, setIdentitySaving] = useState(false);
  const [bidderNameDraft, setBidderNameDraft] = useState(bidderName || '');
  const [buyerNameDraft, setBuyerNameDraft] = useState(bidAnalysisBuyerName || '');
  const { data: credentialFactsData } = useCredentialFacts();
  const credentialAvailableSections = useMemo(
    () => credentialFactsData?.allSections || [],
    [credentialFactsData?.allSections],
  );
  // null 表示用户尚未调整：默认引用资信库中全部有内容的类别（对齐桌面自动带入）。
  const [credentialSections, setCredentialSections] = useState<string[] | null>(null);
  const effectiveCredentialSections = useMemo(
    () => (credentialSections === null
      ? credentialAvailableSections
      : credentialSections.filter((section) => credentialAvailableSections.includes(section))),
    [credentialAvailableSections, credentialSections],
  );
  const [insertingCredentials, setInsertingCredentials] = useState(false);
  const hasOutline = Boolean(outlineData?.outline?.length);
  const running = starting || task?.status === 'running';
  const adjustmentRunning = adjustmentTask?.status === 'running';
  const busy = running || adjustmentRunning;
  const taskFailed = task?.status === 'error';
  const agentV2Text = describeAgentV2State(task?.stats?.agent_v2);
  const activeGroup = globalFacts.find((group) => group.id === selectedGroupId) || globalFacts[0] || null;
  const progress = getProgress(task, globalFacts.length > 0);
  const statusKey = running ? 'running' : taskFailed ? 'error' : globalFacts.length ? 'success' : 'idle';
  const latestLog = task?.logs?.[task.logs.length - 1] || '';
  const totalChars = useMemo(() => globalFacts.reduce((sum, group) => sum + group.content.length, 0), [globalFacts]);
  const dirty = Boolean(activeGroup && (draftTitle !== activeGroup.title || draftContent !== activeGroup.content));
  const subjectIdentity = useMemo(() => analyzeSubjectIdentity({
    bidderName: bidderNameDraft || bidderName,
    buyerName: buyerNameDraft || bidAnalysisBuyerName,
    tenderMarkdown,
    existingReplacements: subjectReplacements,
  }), [bidAnalysisBuyerName, bidderName, bidderNameDraft, buyerNameDraft, subjectReplacements, tenderMarkdown]);
  const detectedAliases = useMemo(() => [
    ...subjectIdentity.bidder.aliases,
    ...subjectIdentity.buyer.aliases,
  ].filter((item) => item.evidence || item.confidence !== 'default' || item.needsReview), [subjectIdentity]);
  const adjustmentPreviousRef = useRef('');

  useEffect(() => {
    if (!adjustmentTask?.task_id) return;
    const signature = `${adjustmentTask.task_id}:${adjustmentTask.status}`;
    const previous = adjustmentPreviousRef.current;
    adjustmentPreviousRef.current = signature;
    if (!previous) return;
    const [previousId, previousStatus] = previous.split(':');
    if (previousId !== adjustmentTask.task_id || previousStatus !== 'running') return;
    if (adjustmentTask.status === 'success') {
      showToast(adjustmentTask.stats?.adjustment?.summary || adjustmentTask.logs?.[adjustmentTask.logs.length - 1] || '全局事实 AI 调整完成', 'success');
    } else if (adjustmentTask.status === 'error') {
      showToast(`全局事实 AI 调整失败：${adjustmentTask.error || adjustmentTask.logs?.[adjustmentTask.logs.length - 1] || '请查看任务日志'}`, 'error');
    }
  }, [adjustmentTask, showToast]);

  const startGlobalFactsAdjustment = async (requirement: string) => {
    if (adjustmentRunning) return;
    if (!globalFacts.length) throw new Error('当前没有可调整的全局事实，请先完成全局事实设定');
    const started = (await window.yibiao?.tasks.startGlobalFactsAdjustment({ requirement })) as BackgroundTaskState | undefined;
    if (!started?.task_id) throw new Error('任务启动响应缺少任务编号');
    onAdjustmentTaskStarted(started);
  };

  const cancelGlobalFactsAdjustment = async () => {
    await window.yibiao?.tasks.cancelTask('global-facts-adjustment', '用户取消全局事实 AI 调整任务');
    showToast('已请求取消全局事实 AI 调整任务', 'info');
  };

  const toggleCredentialSection = (section: string, checked: boolean) => {
    const next = new Set(effectiveCredentialSections);
    if (checked) next.add(section);
    else next.delete(section);
    setCredentialSections(Array.from(next));
  };

  const insertCredentialFacts = async () => {
    if (!activeGroup) {
      showToast('请先选择或新增一个事实大项，再插入资信库事实', 'info');
      return;
    }
    if (!effectiveCredentialSections.length) {
      showToast('请至少勾选一个资信库类别', 'info');
      return;
    }
    if (insertingCredentials) return;
    setInsertingCredentials(true);
    try {
      const material = await fetchCredentialFacts(effectiveCredentialSections);
      if (!material.markdown.trim()) {
        showToast('所选资信库类别没有可引用的事实', 'info');
        return;
      }
      setDraftContent((prev) => `${prev.trimEnd()}${prev.trim() ? '\n\n' : ''}${material.markdown}`.trim());
      showToast('已插入到当前大项，请保存后生效；插入不会覆盖已有内容', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取资信库事实失败', 'error');
    } finally {
      setInsertingCredentials(false);
    }
  };

  const startGeneration = useCallback(async () => {
    if (!hasOutline) {
      showToast('请先生成目录，再进行全局事实设定', 'info');
      return;
    }

    try {
      setStarting(true);
      const payload = credentialFactsData
        ? { credential_sections: effectiveCredentialSections }
        : {};
      const startedTask = (await window.yibiao?.tasks.startGlobalFactsGeneration(payload)) as BackgroundTaskState | undefined;
      if (!startedTask?.task_id) throw new Error('任务启动响应缺少任务编号');
      onTaskStarted(startedTask);
      showToast(startedTask.reused ? '任务正在运行，已恢复显示当前进度' : '全局事实设定任务已启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动全局事实设定失败', 'error');
    } finally {
      setStarting(false);
    }
  }, [credentialFactsData, effectiveCredentialSections, hasOutline, onTaskStarted, showToast]);

  const cancelGeneration = useCallback(async () => {
    if (cancelling) return;
    try {
      setCancelling(true);
      await window.yibiao?.tasks.cancelTask('global-facts-generation', '用户取消全局事实设定任务');
      showToast('已请求取消全局事实设定任务', 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '取消全局事实设定失败', 'error');
    } finally {
      setCancelling(false);
    }
  }, [cancelling, showToast]);

  useEffect(() => {
    if (!globalFacts.length) {
      setSelectedGroupId(null);
      return;
    }

    setSelectedGroupId((prev) => globalFacts.some((group) => group.id === prev) ? prev : globalFacts[0].id);
  }, [globalFacts]);

  useEffect(() => {
    if (!activeGroup) {
      setDraftTitle('');
      setDraftContent('');
      return;
    }

    setDraftTitle(activeGroup.title);
    setDraftContent(activeGroup.content);
  }, [activeGroup?.id, activeGroup?.title, activeGroup?.content]);

  useEffect(() => {
    if (subjectIdentityOpenSignal > 0) {
      setIdentityDialogOpen(true);
    }
  }, [subjectIdentityOpenSignal]);

  useEffect(() => {
    setBidderNameDraft(bidderName || '');
  }, [bidderName]);

  useEffect(() => {
    setBuyerNameDraft((prev) => prev || bidAnalysisBuyerName || '');
  }, [bidAnalysisBuyerName]);

  useEffect(() => {
    setCredentialSections((prev) => (
      prev === null ? null : prev.filter((section) => credentialAvailableSections.includes(section))
    ));
  }, [credentialAvailableSections]);

  // 主动弹窗：进入 STEP 04 时若本项目尚未确认过主体身份，提示用户统一确认投标主体身份。
  const seedAttemptedRef = useRef(false);
  useEffect(() => {
    if (suppressSubjectIdentityPrompt) return;
    if (seedAttemptedRef.current) return;
    const promptStatus = subjectIdentityPromptKey
      ? window.localStorage.getItem(subjectIdentityPromptKey)
      : null;
    if (!shouldPromptSubjectIdentityConfirmation({
      bidderName,
      buyerName: bidAnalysisBuyerName,
      tenderMarkdown,
      existingReplacements: subjectReplacements,
      promptStatus: promptStatus === 'confirmed' || promptStatus === 'dismissed' ? promptStatus : null,
    })) return;
    seedAttemptedRef.current = true;
    setIdentityDialogOpen(true);
  }, [subjectReplacements, bidderName, bidAnalysisBuyerName, tenderMarkdown, subjectIdentityPromptKey, suppressSubjectIdentityPrompt]);

  const confirmSubjectIdentity = async () => {
    const bidder = bidderNameDraft.trim();
    const buyer = buyerNameDraft.trim();
    if (!bidder) {
      showToast('请先填写我方公司全称', 'info');
      return;
    }
    try {
      setIdentitySaving(true);
      await onBidderNameChange(bidder);
      const replacements = buildSubjectIdentityReplacements({
        bidderName: bidder,
        buyerName: buyer,
        tenderMarkdown,
        existingReplacements: subjectReplacements,
      });
      await onSubjectReplacementsChange(replacements);
      if (subjectIdentityPromptKey) window.localStorage.setItem(subjectIdentityPromptKey, 'confirmed');
      setIdentityDialogOpen(false);
      showToast('投标主体身份与代称替换表已确认', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存投标主体身份失败', 'error');
    } finally {
      setIdentitySaving(false);
    }
  };

  const renderAliasCandidates = (title: string, aliases: SubjectAliasCandidate[]) => (
    <div className="grid gap-2.5 rounded-lg border border-line bg-surface-subtle p-3.5">
      <strong className="text-sm text-ink">{title}</strong>
      <div className="flex flex-wrap gap-2">
        {aliases.map((item) => (
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] ${item.needsReview ? 'border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] text-[var(--status-warning)]' : 'border-brand-subtle bg-brand-subtle text-brand'}`} key={`${item.group}-${item.alias}`}>
            {item.alias}
            {item.needsReview && <em className="text-[11px] not-italic">需确认</em>}
          </span>
        ))}
      </div>
    </div>
  );

  const saveFacts = async (nextFacts: GlobalFactGroupState[], message = '全局事实已保存') => {
    try {
      setSaving(true);
      await onGlobalFactsSaved(nextFacts);
      showToast(message, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存全局事实失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const saveActiveGroup = async () => {
    if (!activeGroup) return;
    const title = draftTitle.trim();
    const content = draftContent.trim();
    if (!title || !content) {
      showToast('标题和内容不能为空', 'info');
      return;
    }

    await saveFacts(globalFacts.map((group) => (
      group.id === activeGroup.id
        ? { ...group, title, content, updated_at: new Date().toISOString() }
        : group
    )));
  };

  const addFactGroup = async () => {
    const nextGroup: GlobalFactGroupState = {
      id: createFactId(),
      title: '新增事实大项',
      content: '- 项目经理：张伟，高级工程师，负责总体协调和质量把关。',
      updated_at: new Date().toISOString(),
    };
    await saveFacts([...globalFacts, nextGroup], '已新增事实大项');
    setSelectedGroupId(nextGroup.id);
  };

  const deleteActiveGroup = async () => {
    if (!activeGroup) return;
    await saveFacts(globalFacts.filter((group) => group.id !== activeGroup.id), '已删除事实大项');
  };

  const copyActiveGroup = async () => {
    if (!draftContent.trim()) {
      showToast('当前没有可复制的内容', 'info');
      return;
    }
    await navigator.clipboard.writeText(draftContent);
    showToast('全局事实内容已复制', 'success');
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto [&>*]:shrink-0 [&>*]:grow-0 [&>*]:basis-auto">
      <Card className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-[18px] px-6 py-[22px] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch">
        <div>
          <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">STEP 04</span>
          <strong className="mb-[5px] mt-[7px] block text-2xl font-bold tracking-[-0.025em] text-ink">全局事实设定</strong>
          <p className="m-0 text-ink-secondary">基于目录提前预设正文会反复用到的事实变量，避免各小节随机生成人员、时间、型号等内容。</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <span className="inline-flex items-baseline gap-[5px] rounded-full border border-[var(--status-success)]/15 bg-[var(--status-success-bg)] px-[11px] py-[9px] text-xs font-extrabold text-ink-secondary"><strong className="m-0 text-base font-bold tracking-normal text-[var(--status-success)]">{globalFacts.length}</strong> 个大项</span>
          <span className="inline-flex items-baseline gap-[5px] rounded-full border border-[var(--status-success)]/15 bg-[var(--status-success-bg)] px-[11px] py-[9px] text-xs font-extrabold text-ink-secondary"><strong className="m-0 text-base font-bold tracking-normal text-[var(--status-success)]">{totalChars}</strong> 字</span>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            size="lg"
            onClick={() => setAdjustmentDialogOpen(true)}
            disabled={busy || !globalFacts.length}
            title="用自然语言增量调整全局事实；结构校验失败时不会保存"
          >
            {adjustmentRunning ? 'AI 正在调整' : 'AI 调整全局事实'}
          </Button>
          <Button size="lg" onClick={() => startGeneration()} disabled={busy || !hasOutline}>
            {running ? '生成中...' : globalFacts.length ? '重新解析' : '开始解析'}
          </Button>
          {running && (
            <Button variant="secondary" size="lg" onClick={() => void cancelGeneration()} disabled={cancelling}>
              {cancelling ? '正在取消...' : '取消生成'}
            </Button>
          )}
        </div>
      </Card>

      <Card className="grid h-[calc(100vh_-_248px)] min-h-[380px] flex-none grid-cols-[340px_minmax(0,1fr)] overflow-hidden max-[1100px]:grid-cols-1">
        <aside className="grid min-h-0 min-w-0 grid-rows-[auto_auto_minmax(0,1fr)_auto] border-r border-line bg-surface max-[1100px]:border-b max-[1100px]:border-r-0 max-[1100px]:border-line" aria-label="全局事实大项列表">
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-[18px]">
            <strong className="text-[18px] text-ink">事实大项</strong>
            <span className={`flex-none rounded-full px-2.5 py-1.5 text-xs font-extrabold transition-colors ${statusBadgeClass[statusKey]}`}>{statusLabels[statusKey]}</span>
          </div>
          <div className={`grid border-b border-line px-3.5 py-3 ${progressCollapsed ? 'gap-0' : 'gap-2.5'}`}>
            <button type="button" className="group grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 border-0 bg-transparent p-0 text-left" onClick={() => setProgressCollapsed((prev) => !prev)} aria-expanded={!progressCollapsed}>
              <span className="text-[13px] font-extrabold text-ink-secondary">设定进度</span>
              <strong className="text-sm font-bold text-brand">{progress}%</strong>
              <em className="rounded-full bg-line px-2 py-1 text-xs font-extrabold not-italic text-ink-muted group-hover:bg-brand-subtle group-hover:text-brand">{progressCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!progressCollapsed && (
              <div className="grid gap-2">
                <div className={`relative h-2.5 overflow-hidden rounded-full bg-brand-subtle ${running ? "after:absolute after:inset-0 after:animate-[content-progress-sweep_1.35s_linear_infinite] after:bg-surface after:content-['']" : ''}`} aria-label={`全局事实设定进度 ${progress}%`}>
                  <span className="block h-full rounded-[inherit] bg-surface transition-[width] duration-[180ms]" style={{ width: `${progress}%` }} />
                </div>
                <p className="m-0 text-xs leading-[1.55] text-ink-muted">{taskFailed ? task?.error || latestLog || '全局事实设定失败，请重新解析。' : latestLog || '点击“开始解析”后，后台会生成全局事实变量。'}</p>
                {taskFailed && <small className="m-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]">失败后不会自动重试，可点击“重新解析”。</small>}
                {agentV2Text && <small className="m-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]">{agentV2Text}</small>}
                {taskFailed && task?.diagnostic_trace_id && <small className="m-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]">诊断编号：{task.diagnostic_trace_id}</small>}
                {task?.status === 'success' && task.degraded && <small className="m-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]">本次已启用安全降级：结果通过最低质量校验，建议人工复核。</small>}
              </div>
            )}
          </div>
          <div className="grid content-start gap-2 overflow-auto p-4 [scrollbar-gutter:stable] max-[1100px]:max-h-[520px]">
            {globalFacts.length ? globalFacts.map((group) => (
              <button
                type="button"
                className={`grid gap-[5px] rounded-lg border p-3.5 text-left transition-colors ${group.id === activeGroup?.id ? 'border-[var(--status-success)]/20 bg-surface shadow-sm' : 'border-transparent bg-transparent hover:border-[var(--status-success)]/20 hover:bg-surface hover:shadow-sm'}`}
                key={group.id}
                onClick={() => setSelectedGroupId(group.id)}
              >
                <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-sm text-ink">{group.title}</strong>
                <small className="overflow-hidden text-ellipsis whitespace-nowrap text-xs text-ink-muted">{group.content.length} 字{group.updated_at ? ` · ${formatUpdatedAt(group.updated_at)}` : ''}</small>
              </button>
            )) : (
              <div className="grid gap-2 rounded-lg border border-dashed border-line bg-surface-subtle p-[18px] text-center text-ink-secondary">
                <strong className="text-ink">{running ? '正在生成全局事实' : '暂无全局事实'}</strong>
                <p className="m-0 text-[13px] leading-[1.7]">{hasOutline ? '点击“开始解析”后，等待后台任务返回事实大项。' : '请先完成目录生成。'}</p>
              </div>
            )}
          </div>
          <div className="border-t border-line px-4 py-3.5">
            <Button variant="secondary" size="lg" className="w-full" onClick={addFactGroup} disabled={busy || saving}>新增大项</Button>
          </div>
        </aside>

        <article className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
          <div className="flex items-start justify-between gap-[18px] border-b border-line px-6 py-5">
            <div>
              <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">事实内容</span>
              <strong className="my-[7px] block text-[22px] font-bold tracking-[-0.02em] text-ink">{activeGroup?.title || '等待全局事实'}</strong>
              <p className="m-0 leading-[1.65] text-ink-secondary">{activeGroup ? '可直接编辑事实变量；保存后会清空旧正文生成缓存，避免继续使用旧内容。' : '全局事实生成完成后，可在这里查看和编辑。'}</p>
            </div>
            <div className="flex flex-none items-center gap-2.5">
              <Button variant="secondary" size="lg" onClick={copyActiveGroup} disabled={!activeGroup || !draftContent}>复制</Button>
              <Button variant="danger" size="lg" onClick={deleteActiveGroup} disabled={!activeGroup || busy || saving}>删除</Button>
              <Button size="lg" onClick={saveActiveGroup} disabled={!activeGroup || !dirty || busy || saving}>保存</Button>
            </div>
          </div>

          {activeGroup ? (
            <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_minmax(320px,0.9fr)] overflow-hidden max-[1100px]:grid-cols-1">
              <div className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden border-r border-line max-[1100px]:border-b max-[1100px]:border-r-0 max-[1100px]:border-line">
                <label className="grid gap-2 border-b border-line bg-surface px-[18px] py-3.5">
                  <span className="text-xs font-extrabold text-ink-secondary">大项标题</span>
                  <input className="w-full rounded-lg border border-line bg-surface-subtle px-3 py-[11px] text-[15px] font-extrabold text-ink outline-none focus:border-[var(--status-success)]/45 focus:ring-[3px] focus:ring-[var(--status-success)]/15" value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} disabled={busy || saving} />
                </label>
                <MarkdownEditor
                  value={draftContent}
                  onChange={setDraftContent}
                  disabled={busy || saving}
                  placeholder="填写后续正文需要统一使用的事实变量，例如人员、时间、型号、服务承诺等..."
                />
              </div>
              <MarkdownFullscreenViewer className="markdown-viewer min-h-0 max-h-none overflow-auto px-6 pb-7 pt-[22px] max-[1100px]:max-h-[520px]" title={`${activeGroup.title}全屏预览`}>
                {draftContent.trim() ? (
                  <MarkdownRenderer allowRawHtml={false}>{draftContent}</MarkdownRenderer>
                ) : (
                  <p className="content-editor-empty">暂无预览内容</p>
                )}
              </MarkdownFullscreenViewer>
            </div>
          ) : (
            <div className="markdown-empty-state min-h-0 overflow-auto">
              <strong>{hasOutline ? '等待全局事实生成' : '请先生成目录'}</strong>
              <p>{hasOutline ? '点击“开始解析”后，AI 会基于目录提前生成正文可能反复用到的短小事实变量。' : '目录生成完成后，点击“开始解析”生成全局事实。'}</p>
            </div>
          )}
        </article>
      </Card>

      <section className="flex flex-col gap-2.5 rounded-lg border border-line bg-surface px-4 py-3.5 text-ink" aria-label="资信库引用">
        <div className="text-sm font-semibold">
          <div>
            <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">资信库引用</span>
            <strong>投标人资信资料</strong>
            <p>
              生成全局事实时，勾选的资信库内容会作为投标人自身事实自动带入提示词（默认带入企业基本信息、资质、员工、业绩）；也可把所选事实插入当前正在编辑的大项。
            </p>
          </div>
          <Button
            variant="secondary"
            size="lg"
            onClick={() => void insertCredentialFacts()}
            disabled={busy || saving || insertingCredentials || !activeGroup || !effectiveCredentialSections.length}
          >
            {insertingCredentials ? '插入中…' : '插入所选到当前大项'}
          </Button>
        </div>
        {credentialAvailableSections.length ? (
          <div className="flex flex-wrap gap-2">
            {credentialAvailableSections.map((section) => (
              <label key={section} className="rounded-md border border-line bg-surface-subtle px-2.5 py-1.5 text-[13px]">
                <input
                  type="checkbox"
                  checked={effectiveCredentialSections.includes(section)}
                  disabled={busy || saving}
                  onChange={(event) => toggleCredentialSection(section, event.target.checked)}
                />
                <span>{CREDENTIAL_SECTION_LABELS[section] || section}</span>
                <small>已填写</small>
              </label>
            ))}
            {!effectiveCredentialSections.length && (
              <small className="text-xs text-ink-secondary">当前未勾选任何类别，生成时将不引用资信库。</small>
            )}
          </div>
        ) : (
          <p className="text-xs text-ink-secondary">
            资信库暂无可引用内容。在「知识库 → 资信库」填写企业基本信息、资质证书、员工档案或项目业绩后，这里会自动出现可选类别。
          </p>
        )}
      </section>

      <SubjectReplacementCard
        value={subjectReplacements}
        onChange={onSubjectReplacementsChange}
        onConfirmIdentity={() => setIdentityDialogOpen(true)}
      />

      <AiAdjustmentDialog
        open={adjustmentDialogOpen}
        onOpenChange={setAdjustmentDialogOpen}
        title="AI 调整全局事实"
        description="用自然语言增量调整事实大项。AI 返回完整新全局事实并做结构校验，校验失败不会保存，原内容保持不变；保存后旧正文生成缓存会被清空。"
        placeholder="例如：将所有章节的质保期统一为 3 年，并新增“售后服务响应时间”大项。"
        examples={[
          '把所有运维响应时间统一改为 15 分钟',
          '新增“项目团队”大项，汇总项目经理和技术负责人信息',
          '删除与评分无关的培训承诺，其他内容保持不变',
        ]}
        task={adjustmentTask}
        onStart={startGlobalFactsAdjustment}
        onCancel={cancelGlobalFactsAdjustment}
      />

      <Dialog.Root open={identityDialogOpen} onOpenChange={(open) => !identitySaving && setIdentityDialogOpen(open)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] grid max-h-[min(780px,calc(100vh_-_40px))] w-[min(860px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_auto_auto_minmax(0,1fr)_auto] gap-4 overflow-hidden rounded-[10px] border border-line bg-surface p-6 shadow-lg" aria-describedby={undefined}>
            <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 [&_h2]:m-0 [&_h2]:text-[22px] [&_h2]:font-semibold [&_h2]:tracking-[-0.02em] [&_h2]:text-ink [&_p]:leading-[1.7] [&_p]:text-ink-secondary">
              <div>
                <Dialog.Title>确认投标主体与代称替换</Dialog.Title>
                <Dialog.Description className="mt-1.5">
                  系统会基于招标文件自动建议代称，确认后用于正文落库前的确定性替换。
                </Dialog.Description>
              </div>
              <Dialog.Close className={buttonVariants({ variant: 'ghost', size: 'icon' })} type="button" aria-label="关闭主体确认弹窗" disabled={identitySaving}>×</Dialog.Close>
            </div>

            <div className="grid grid-cols-2 gap-3.5 max-[900px]:grid-cols-1">
              <label className="grid gap-1.5">
                <span className="text-xs text-ink-secondary">我方公司全称</span>
                <input
                  className="h-[42px] rounded-lg border border-brand-subtle bg-brand-subtle px-3 text-sm text-ink outline-none focus:border-brand/40 focus:bg-surface focus:ring-4 focus:ring-brand-subtle"
                  value={bidderNameDraft}
                  onChange={(event) => setBidderNameDraft(event.target.value)}
                  placeholder="如：内蒙古思沃科技有限公司"
                  autoComplete="off"
                />
              </label>
              <label className="grid gap-1.5">
                <span className="text-xs text-ink-secondary">采购人/招标人全称</span>
                <input
                  className="h-[42px] rounded-lg border border-brand-subtle bg-brand-subtle px-3 text-sm text-ink outline-none focus:border-brand/40 focus:bg-surface focus:ring-4 focus:ring-brand-subtle"
                  value={buyerNameDraft}
                  onChange={(event) => setBuyerNameDraft(event.target.value)}
                  placeholder="系统会优先从 STEP 02 甲方信息带出"
                  autoComplete="off"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3.5 max-[900px]:grid-cols-1">
              {renderAliasCandidates('我方代称', subjectIdentity.bidder.aliases)}
              {renderAliasCandidates('采购人代称', subjectIdentity.buyer.aliases)}
            </div>

            {detectedAliases.length > 0 && (
              <div className="grid min-h-0 gap-2.5 overflow-hidden rounded-lg border border-line bg-surface p-3.5">
                <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">自动识别证据</span>
                <div className="grid min-h-0 gap-2.5 overflow-auto pr-1">
                  {detectedAliases.map((item) => (
                    <div className={`grid gap-2 rounded-lg border p-3 ${item.needsReview ? 'border-[var(--status-warning)]/25 bg-[var(--status-warning-bg)]' : 'border-line bg-surface-subtle'}`} key={`evidence-${item.group}-${item.alias}`}>
                      <div className="flex min-w-0 items-center gap-2">
                        <strong className="flex-none text-sm text-ink">{item.alias}</strong>
                        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-ink-secondary">{item.group === 'bidder' ? '我方组' : '采购人组'} · {item.reason}</span>
                      </div>
                      {item.evidence && <p className="m-0 text-[13px] leading-[1.7] text-ink">{item.evidence}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-3">
              <Dialog.Close asChild>
                <Button
                  variant="secondary"
                  size="lg"
                  disabled={identitySaving}
                  onClick={() => {
                    if (subjectIdentityPromptKey) window.localStorage.setItem(subjectIdentityPromptKey, 'dismissed');
                  }}
                >
                  稍后处理
                </Button>
              </Dialog.Close>
              <Button size="lg" onClick={() => void confirmSubjectIdentity()} disabled={identitySaving}>
                {identitySaving ? '保存中...' : '确认使用'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export default GlobalFactsPage;
