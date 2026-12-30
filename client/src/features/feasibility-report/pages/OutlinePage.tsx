import { useEffect, useMemo, useRef, useState } from 'react';
import { Settings as SettingsIcon } from 'lucide-react';
import * as Dialog from '@radix-ui/react-dialog';
import { useToast } from '../../../shared/ui';
import { Button, Input, Select, Textarea } from '../../../shared/ui/primitives';
import { cn } from '../../../shared/lib/cn';
import { knowledgeBaseApi } from '../../../shared/api/knowledge-base';
import type { OutlineData, OutlineItem } from '../../../shared/types';
import { formatOutlineTitle } from '../../../shared/utils/outlineNumbering';
import { DEFAULT_EXPORT_FORMAT } from '../../../shared/types/exportFormat';
import type { FeasibilityBackgroundTaskState, FeasibilityOutlineTemplate, FeasibilitySaveOutlineRequest } from '../types';
import { FEASIBILITY_OUTLINE_TEMPLATE_LABELS } from '../types';

interface OutlinePageProps {
  outlineTemplate: FeasibilityOutlineTemplate;
  targetWords: number;
  referenceDocumentIds: string[];
  outlineData: OutlineData | null;
  task?: FeasibilityBackgroundTaskState;
  running: boolean;
  locked: boolean;
  hasAnalysis: boolean;
  onConfigChange: (config: { outlineTemplate: FeasibilityOutlineTemplate; targetWords: number; referenceDocumentIds: string[] }) => Promise<void>;
  onOutlineSaved: (request: FeasibilitySaveOutlineRequest) => Promise<void>;
  onStart: (config: { outlineTemplate: FeasibilityOutlineTemplate; targetWords: number; referenceDocumentIds: string[] }) => Promise<void>;
}

interface KnowledgeDocumentOption {
  id: string;
  file_name: string;
  status: string;
}

function collectIds(items: OutlineItem[], ids: string[] = []) {
  items.forEach((item) => {
    ids.push(item.id);
    if (item.children?.length) collectIds(item.children, ids);
  });
  return ids;
}

function findItem(items: OutlineItem[], id: string): OutlineItem | null {
  for (const item of items) {
    if (item.id === id) return item;
    if (item.children?.length) {
      const found = findItem(item.children, id);
      if (found) return found;
    }
  }
  return null;
}

function mapItems(items: OutlineItem[], mapper: (item: OutlineItem) => OutlineItem): OutlineItem[] {
  return items.map((item) => {
    const withMappedChildren = item.children?.length
      ? { ...item, children: mapItems(item.children, mapper) }
      : item;
    return mapper(withMappedChildren);
  });
}

function removeItem(items: OutlineItem[], id: string): OutlineItem[] {
  return items.filter((item) => item.id !== id).map((item) => (
    item.children?.length ? { ...item, children: removeItem(item.children, id) } : item
  ));
}

function renumberWithMap(items: OutlineItem[], prefix = ''): { outline: OutlineItem[]; idMap: Record<string, string> } {
  const idMap: Record<string, string> = {};
  const outline = items.map((item, index) => {
    const id = prefix ? `${prefix}.${index + 1}` : `${index + 1}`;
    const child = item.children?.length ? renumberWithMap(item.children, id) : null;
    idMap[item.id] = id;
    if (child) Object.assign(idMap, child.idMap);
    return {
      ...item,
      id,
      children: child?.outline,
    };
  });
  return { outline, idMap };
}

function formatDuration(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return `${minutes}:${seconds}`;
}

const templateIds = Object.keys(FEASIBILITY_OUTLINE_TEMPLATE_LABELS) as FeasibilityOutlineTemplate[];
const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';
const COMMAND_BAR = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-[18px] rounded-lg border border-line bg-surface px-6 py-[22px] shadow-[var(--yb-shadow)] max-[1100px]:grid-cols-1';
const COMMAND_STRONG = 'my-[7px] block text-[24px] tracking-[-0.025em] text-ink';
const COMMAND_TEXT = 'm-0 text-ink-secondary';
const COMMAND_ACTIONS = 'flex items-center gap-2.5 max-[860px]:justify-start';
const CONFIG_ACTION = 'grid h-[42px] w-[42px] place-items-center rounded-lg border border-brand-subtle bg-brand-subtle text-brand hover:border-brand/30 disabled:cursor-not-allowed disabled:opacity-50';
const RESULT_HEAD = 'flex min-w-0 items-center justify-between gap-3 border-b border-line px-5 py-[18px]';
const RESULT_HEAD_STRONG = 'text-[18px] text-ink';
const RESULT_HEAD_SPAN = 'text-[13px] text-ink-muted';
const STATS = 'grid gap-2.5 border-b border-line px-3.5 py-3';
const STATS_BUTTON = 'group grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 border-0 bg-transparent p-0 text-left';
const STATS_LABEL = 'text-[13px] font-extrabold text-ink-secondary';
const STATS_VALUE = 'text-sm text-brand';
const STATS_TOGGLE = 'rounded-full bg-line px-2 py-1 text-xs font-extrabold not-italic text-ink-muted group-hover:bg-brand-subtle group-hover:text-brand';
const STATS_BODY = 'grid gap-2';
const STATS_MESSAGE = 'm-0 text-xs leading-[1.55] text-ink-muted';
const STATS_ERROR = 'm-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]';
const META = 'flex flex-wrap gap-2';
const META_ITEM = 'rounded-full border border-line bg-line px-2 py-[5px] text-xs font-extrabold text-ink-muted';
const LOG_LIST = 'grid content-start gap-3 overflow-auto p-[18px] [scroll-padding-top:18px] [scrollbar-gutter:stable] max-[1100px]:max-h-[520px]';
const LOG_ITEM = 'm-0 rounded-lg border border-line bg-surface px-3.5 py-3 leading-[1.65] text-ink-secondary';
const WORKSPACE = 'grid h-auto min-h-0 grid-cols-[300px_minmax(360px,1fr)_340px] overflow-hidden rounded-lg border border-line bg-surface shadow-[var(--yb-shadow)] max-[1100px]:grid-cols-1';
const PROGRESS_PANEL = 'grid min-w-0 min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] border-r border-line bg-surface max-[1100px]:border-r-0 max-[1100px]:border-b max-[1100px]:border-line';
const TREE_PANEL = 'grid min-w-0 min-h-0 grid-rows-[auto_minmax(0,1fr)]';
const DETAIL_PANEL = 'grid min-w-0 min-h-0 grid-rows-[auto_minmax(0,1fr)] border-l border-line bg-surface max-[1100px]:border-l-0 max-[1100px]:border-b max-[1100px]:border-line';
const TREE_TOOLS = 'flex flex-none flex-wrap justify-end gap-2';
const TREE_TOOL_BUTTON = 'rounded-full border border-brand-subtle bg-brand-subtle px-2.5 py-[7px] text-xs font-extrabold text-brand disabled:cursor-not-allowed disabled:opacity-[0.48]';
const TREE_LIST = 'overflow-auto px-3 pt-2.5 pb-3 max-[1100px]:max-h-[520px]';
const TREE_ITEM = 'relative mb-[3px] grid w-full grid-cols-[26px_minmax(0,1fr)] items-stretch gap-1.5 rounded-[10px] border border-transparent bg-transparent px-[5px] py-[3px] text-left transition-[background-color,border-color,box-shadow,color,transform] duration-[140ms] ease-[ease] hover:border-brand-subtle hover:bg-surface hover:shadow-[var(--yb-shadow-xs)]';
const TREE_TOGGLE = 'inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg border border-brand-subtle bg-brand-subtle text-xs font-black text-brand transition-[transform,background-color] duration-[160ms] ease-[ease] focus-visible:outline-none disabled:cursor-default enabled:hover:bg-brand-subtle';
const TREE_CONTENT = 'flex min-w-0 items-center justify-between gap-1.5 border-0 bg-transparent py-0.5 pl-0 pr-[3px] text-left transition-[background-color,border-color,box-shadow,color,transform] duration-[140ms] ease-[ease] focus-visible:outline-none';
const TREE_CONTENT_TEXT = 'min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-[13px] leading-[1.35] text-ink';
const DETAIL_BODY = 'grid max-h-none content-start gap-[18px] overflow-auto p-[22px] max-[1100px]:max-h-[520px]';
const DETAIL_TEXT = 'm-0 leading-[1.75] text-ink-secondary';
const DETAIL_ACTIONS = 'flex flex-wrap gap-2.5';
const CONFIG_CARD = 'fixed left-1/2 top-1/2 z-[101] grid h-[min(820px,calc(100vh_-_40px))] w-[min(1220px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[minmax(0,1fr)_auto] gap-[18px] overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-[var(--yb-shadow-lg)] max-[860px]:h-[calc(100vh_-_28px)] max-[860px]:w-[calc(100vw_-_28px)] max-[860px]:gap-3.5 max-[860px]:p-5';
const CONFIG_BODY = 'grid min-h-0 grid-cols-[minmax(320px,0.92fr)_minmax(0,1fr)] gap-[18px] overflow-hidden max-[860px]:grid-cols-1 max-[860px]:grid-rows-[auto_minmax(360px,1fr)] max-[860px]:overflow-auto';
const CONFIG_LEFT = 'flex min-h-0 flex-col gap-3.5 overflow-auto pr-1 [scrollbar-gutter:stable] max-[860px]:overflow-visible max-[860px]:pr-0';
const CONFIG_SECTION = 'grid min-h-0 gap-3';
const CONFIG_HEAD = 'flex items-center justify-between gap-3';
const CONFIG_HEAD_STRONG = 'text-[15px] text-ink';
const CONFIG_HEAD_SPAN = 'text-[13px] text-ink-muted';
const KNOWLEDGE_PICKER = 'grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden';
const KNOWLEDGE_LIST = 'grid gap-2';
const KNOWLEDGE_DOC = 'grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-2.5 rounded-lg border border-line bg-surface px-3 py-2.5 transition-[background-color,border-color,box-shadow,color,transform] duration-[140ms] ease-[ease]';
const KNOWLEDGE_EMPTY = 'rounded-lg border border-dashed border-line bg-surface-subtle p-[18px] text-center text-xs text-ink-muted';
const DIALOG_ACTIONS = 'flex flex-none flex-wrap items-center justify-end gap-2.5 border-t border-line pt-3.5';

function OutlinePage({
  outlineTemplate,
  targetWords,
  referenceDocumentIds,
  outlineData,
  task,
  running,
  locked,
  hasAnalysis,
  onConfigChange,
  onOutlineSaved,
  onStart,
}: OutlinePageProps) {
  const { showToast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draftTemplate, setDraftTemplate] = useState<FeasibilityOutlineTemplate>(outlineTemplate);
  const [draftWords, setDraftWords] = useState(String(targetWords));
  const [draftKnowledgeIds, setDraftKnowledgeIds] = useState(referenceDocumentIds);
  const [knowledgeDocuments, setKnowledgeDocuments] = useState<KnowledgeDocumentOption[]>([]);
  const [selectedItemId, setSelectedItemId] = useState('');
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [progressCollapsed, setProgressCollapsed] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const logListRef = useRef<HTMLDivElement | null>(null);

  const selectedItem = useMemo(
    () => (outlineData?.outline?.length && selectedItemId ? findItem(outlineData.outline, selectedItemId) : null),
    [outlineData, selectedItemId],
  );
  const progressLogs = task?.logs || [];
  const latestLog = progressLogs[progressLogs.length - 1] || '';
  const failed = task?.status === 'error';
  const mutationLocked = running || locked;
  const adjusting = task?.type === 'feasibility-outline-adjustment';
  const progress = running
    ? Math.max(5, Math.min(99, Number(task?.progress || 0) || 5))
    : failed
      ? Math.max(0, Math.min(99, Number(task?.progress || 0) || 0))
      : outlineData || task?.status === 'success'
        ? 100
        : 0;
  const statusMessage = failed ? task?.error || latestLog || (adjusting ? '目录调整失败' : '目录生成失败') : latestLog || '等待生成任务启动。';
  const startedAt = task?.started_at ? Date.parse(task.started_at) : NaN;
  const updatedAt = task?.updated_at ? Date.parse(task.updated_at) : NaN;
  const elapsedText = running && Number.isFinite(startedAt) ? `已运行 ${formatDuration(nowTick - startedAt)}` : '';
  const staleText = running && Number.isFinite(updatedAt) ? `最近更新 ${Math.floor(Math.max(0, nowTick - updatedAt) / 1000)} 秒前` : '';

  useEffect(() => {
    knowledgeBaseApi.list()
      .then((index) => setKnowledgeDocuments(index.documents || []))
      .catch(() => setKnowledgeDocuments([]));
  }, []);

  useEffect(() => {
    const ids = outlineData?.outline ? collectIds(outlineData.outline) : [];
    setExpandedItems(new Set(ids));
    if (!selectedItemId && ids[0]) setSelectedItemId(ids[0]);
  }, [outlineData, selectedItemId]);

  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (logListRef.current) {
      logListRef.current.scrollTop = logListRef.current.scrollHeight;
    }
  }, [progressLogs.length]);

  const openDialog = () => {
    setDraftTemplate(outlineTemplate);
    setDraftWords(String(targetWords));
    setDraftKnowledgeIds(referenceDocumentIds);
    setDialogOpen(true);
  };

  const saveConfigAndStart = async () => {
    const words = Math.round(Number(draftWords) || 0);
    if (words < 1000) {
      showToast('目标总字数不能低于 1000', 'info');
      return;
    }
    const config = {
      outlineTemplate: draftTemplate,
      targetWords: words,
      referenceDocumentIds: draftKnowledgeIds,
    };
    try {
      await onConfigChange(config);
      setDialogOpen(false);
      await onStart(config);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动目录生成失败', 'error');
    }
  };

  const persist = async (outline: OutlineItem[], reason: FeasibilitySaveOutlineRequest['reason'], affectedNodeIds?: string[]) => {
    const numbered = renumberWithMap(outline);
    try {
      await onOutlineSaved({
        outlineData: { ...(outlineData || { outline: [] }), outline: numbered.outline },
        reason,
        idMap: numbered.idMap,
        affectedNodeIds: affectedNodeIds?.map((id) => numbered.idMap[id] || id),
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存目录失败', 'error');
      return;
    }
    setSelectedItemId((prev) => (prev ? numbered.idMap[prev] || prev : prev));
    setExpandedItems((prev) => new Set([...prev].map((id) => numbered.idMap[id] || id)));
  };

  const saveEditing = async () => {
    if (!outlineData?.outline || !selectedItem) return;
    const title = editTitle.trim();
    if (!title) {
      showToast('请填写目录标题', 'info');
      return;
    }
    await persist(mapItems(outlineData.outline, (item) => (
      item.id === selectedItem.id ? { ...item, title, description: editDescription.trim() } : item
    )), 'edit', [selectedItem.id]);
    setEditing(false);
    showToast('目录项已保存', 'success');
  };

  const addRoot = async () => {
    if (mutationLocked) return;
    const outline = [...(outlineData?.outline || []), { id: 'temp', title: '新章节', description: '' }];
    await persist(outline, 'add-root', ['temp']);
  };

  const addChild = async (parentId: string) => {
    if (!outlineData?.outline) return;
    if ((parentId.split('.').length) >= 3) {
      showToast('最多支持三级目录', 'info');
      return;
    }
    await persist(mapItems(outlineData.outline, (item) => (
      item.id === parentId
        ? { ...item, children: [...(item.children || []), { id: `${parentId}.temp`, title: '新小节', description: '' }] }
        : item
    )), 'add-child', [parentId, `${parentId}.temp`]);
  };

  const deleteItem = async (id: string) => {
    if (!outlineData?.outline) return;
    await persist(removeItem(outlineData.outline, id), 'delete');
    setSelectedItemId('');
  };

  const renderItem = (item: OutlineItem, level = 0) => {
    const hasChildren = Boolean(item.children?.length);
    const expanded = expandedItems.has(item.id);
    return (
      <div key={item.id} style={{ marginLeft: `${level * 12}px` }}>
        <div
          className={cn(
            TREE_ITEM,
            selectedItemId === item.id && 'border-brand-subtle bg-surface shadow-[var(--yb-shadow-xs)]',
          )}
        >
          <button
            type="button"
            className={cn(
              TREE_TOGGLE,
              !hasChildren && 'border-transparent bg-surface-subtle text-ink-secondary',
              expanded && '[transform:rotate(90deg)]',
            )}
            onClick={() => hasChildren && setExpandedItems((prev) => {
              const next = new Set(prev);
              if (next.has(item.id)) next.delete(item.id);
              else next.add(item.id);
              return next;
            })}
            disabled={!hasChildren}
          >
            {hasChildren ? '›' : '•'}
          </button>
          <button type="button" className={TREE_CONTENT} onClick={() => { setSelectedItemId(item.id); setEditing(false); }}>
            <strong className={TREE_CONTENT_TEXT}>{formatOutlineTitle(item.id, item.title, DEFAULT_EXPORT_FORMAT.headings[Math.min(item.id.split('.').length - 1, 5)])}</strong>
          </button>
        </div>
        {hasChildren && expanded && item.children?.map((child) => renderItem(child, level + 1))}
      </div>
    );
  };

  return (
    <div className="grid h-full min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden">
      <section className={COMMAND_BAR}>
        <div>
          <span className={SECTION_KICKER}>STEP 04</span>
          <strong className={COMMAND_STRONG}>报告目录</strong>
          <p className={COMMAND_TEXT}>当前模板：{FEASIBILITY_OUTLINE_TEMPLATE_LABELS[outlineTemplate]}；目标约 {targetWords.toLocaleString('zh-CN')} 字；知识库 {referenceDocumentIds.length ? `已选 ${referenceDocumentIds.length} 个文档` : '未选择'}。</p>
        </div>
        <div className={COMMAND_ACTIONS}>
          <button type="button" className={CONFIG_ACTION} onClick={openDialog} disabled={running || mutationLocked || !hasAnalysis} aria-label="打开目录生成配置" title="目录生成配置">
            <SettingsIcon aria-hidden="true" className="h-5 w-5" strokeWidth={1.8} />
          </button>
          <Button size="lg" type="button" onClick={openDialog} disabled={running || mutationLocked || !hasAnalysis}>
            {running
              ? (adjusting ? 'AI 正在调整目录' : 'AI 正在生成目录')
              : outlineData ? '重新生成目录' : '生成报告目录'}
          </Button>
        </div>
      </section>

      <section className={WORKSPACE}>
        <aside className={PROGRESS_PANEL}>
          <div className={RESULT_HEAD}>
            <strong className={RESULT_HEAD_STRONG}>{adjusting ? '调整过程' : '生成过程'}</strong>
            <span className={RESULT_HEAD_SPAN}>{running ? '进行中' : failed ? '失败' : outlineData ? '已完成' : '等待开始'}</span>
          </div>
          <div className={cn(STATS, progressCollapsed && 'gap-0')}>
            <button className={STATS_BUTTON} type="button" onClick={() => setProgressCollapsed((prev) => !prev)} aria-expanded={!progressCollapsed}>
              <span className={STATS_LABEL}>{adjusting ? '调整进度' : '生成进度'}</span>
              <strong className={STATS_VALUE}>{progress}%</strong>
              <em className={STATS_TOGGLE}>{progressCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!progressCollapsed && (
              <div className={STATS_BODY}>
                <div className="relative h-2.5 overflow-hidden rounded-full bg-brand-subtle" aria-label={`${adjusting ? '目录调整' : '目录生成'}进度 ${progress}%`}>
                  <span
                    className="block h-full rounded-[inherit] bg-surface transition-[width] duration-[180ms] ease-[ease]"
                    style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
                  />
                </div>
                <p className={STATS_MESSAGE}>{statusMessage}</p>
                {(elapsedText || staleText) && (
                  <div className={META}>
                    {elapsedText && <span className={META_ITEM}>{elapsedText}</span>}
                    {staleText && <span className={META_ITEM}>{staleText}</span>}
                  </div>
                )}
                {failed && <small className={STATS_ERROR}>{task?.error || latestLog || (adjusting ? '目录调整失败' : '目录生成失败')}</small>}
              </div>
            )}
          </div>
          <div className={LOG_LIST} ref={logListRef}>
            {progressLogs.length ? progressLogs.map((item, index) => (
              <p
                className={cn(LOG_ITEM, index === progressLogs.length - 1 && 'border-brand-subtle text-ink shadow-[var(--yb-shadow-sm)]')}
                key={`${item}-${index}`}
              >
                {item}
              </p>
            )) : <p className={LOG_ITEM}>等待生成任务启动。</p>}
          </div>
        </aside>

        <section className={TREE_PANEL}>
          <div className={RESULT_HEAD}>
            <div className="grid gap-1">
              <strong className={RESULT_HEAD_STRONG}>目录结构</strong>
              <span className={RESULT_HEAD_SPAN}>{outlineData?.outline?.length || 0} 个一级目录</span>
            </div>
            <div className={TREE_TOOLS}>
              <button className={TREE_TOOL_BUTTON} type="button" onClick={() => { void addRoot(); }} disabled={mutationLocked || !outlineData}>新增一级</button>
            </div>
          </div>
          {outlineData?.outline?.length ? (
            <div className={TREE_LIST}>
              {outlineData.outline.map((item) => renderItem(item))}
            </div>
          ) : (
            <div className="markdown-empty-state min-h-[360px]">
              <strong>尚未生成目录</strong>
              <p>{hasAnalysis ? '选择大纲模板并生成三级以内报告目录。' : '请先完成资料分析。'}</p>
            </div>
          )}
        </section>

        <aside className={DETAIL_PANEL}>
          <div className={RESULT_HEAD}>
            <div className="grid gap-1">
              <strong className={RESULT_HEAD_STRONG}>目录项详情</strong>
              <span className={RESULT_HEAD_SPAN}>{selectedItem ? selectedItem.id : '未选择'}</span>
            </div>
          </div>
          {selectedItem ? (
            <div className={DETAIL_BODY}>
              {editing ? (
                <>
                  <label className="grid gap-2">
                    <span className="text-[13px] font-extrabold text-ink-secondary">标题</span>
                    <Input value={editTitle} onChange={(event) => setEditTitle(event.target.value)} disabled={mutationLocked} />
                  </label>
                  <label className="grid gap-2">
                    <span className="text-[13px] font-extrabold text-ink-secondary">写作重点</span>
                    <Textarea className="min-h-[160px] resize-y" value={editDescription} onChange={(event) => setEditDescription(event.target.value)} disabled={mutationLocked} />
                  </label>
                  <div className={DETAIL_ACTIONS}>
                    <Button size="lg" type="button" onClick={() => { void saveEditing(); }} disabled={mutationLocked}>保存</Button>
                    <Button size="lg" type="button" variant="secondary" onClick={() => setEditing(false)}>取消</Button>
                  </div>
                </>
              ) : (
                <>
                  <h3 className="m-0 text-[22px] tracking-[-0.02em] text-ink">{selectedItem.title}</h3>
                  <p className={DETAIL_TEXT}>{selectedItem.description || '无写作重点'}</p>
                  <div className={DETAIL_ACTIONS}>
                    <Button size="lg" type="button" onClick={() => { setEditTitle(selectedItem.title); setEditDescription(selectedItem.description || ''); setEditing(true); }} disabled={mutationLocked}>编辑</Button>
                    <Button size="lg" type="button" variant="secondary" onClick={() => { void addChild(selectedItem.id); }} disabled={mutationLocked}>添加子项</Button>
                    <Button size="lg" type="button" variant="danger" onClick={() => { void deleteItem(selectedItem.id); }} disabled={mutationLocked}>删除</Button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="markdown-empty-state min-h-[360px]">
              <strong>选择一个目录项</strong>
              <p>在左侧目录树中选择章节后，可查看并编辑标题和写作重点。</p>
            </div>
          )}
        </aside>
      </section>

      <Dialog.Root open={dialogOpen} onOpenChange={setDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={CONFIG_CARD}>
            <Dialog.Title className="sr-only">生成报告目录</Dialog.Title>
            <Dialog.Description className="sr-only">选择大纲模板、目标字数和可选知识库文档。</Dialog.Description>
            <div className={CONFIG_BODY}>
              <div className={CONFIG_LEFT}>
                <section className={CONFIG_SECTION}>
                  <div className={CONFIG_HEAD}>
                    <strong className={CONFIG_HEAD_STRONG}>目录生成配置</strong>
                    <span className={CONFIG_HEAD_SPAN}>最多三级目录</span>
                  </div>
                  <div>
                    <label>
                      <span>大纲模板</span>
                      <Select value={draftTemplate} onChange={(event) => setDraftTemplate(event.target.value as FeasibilityOutlineTemplate)}>
                        {templateIds.map((id) => <option value={id} key={id}>{FEASIBILITY_OUTLINE_TEMPLATE_LABELS[id]}</option>)}
                      </Select>
                    </label>
                    <label>
                      <span>目标总字数</span>
                      <Input value={draftWords} onChange={(event) => setDraftWords(event.target.value)} />
                    </label>
                  </div>
                  <small>目标总字数不能低于 1000。保存目录会清空关键参数和受影响章节正文。</small>
                </section>
              </div>
              <section className={cn(CONFIG_SECTION, KNOWLEDGE_PICKER)}>
                <div className={CONFIG_HEAD}>
                  <strong className={CONFIG_HEAD_STRONG}>参考知识库</strong>
                  <span className={CONFIG_HEAD_SPAN}>已选择 {draftKnowledgeIds.length} 个文档</span>
                </div>
                <div className={KNOWLEDGE_LIST}>
                  {knowledgeDocuments.filter((doc) => doc.status === 'success').map((doc) => {
                    const selected = draftKnowledgeIds.includes(doc.id);
                    return (
                      <label
                        key={doc.id}
                        className={cn(
                          KNOWLEDGE_DOC,
                          selected && 'border-brand/35 bg-brand-subtle',
                        )}
                      >
                        <input
                          className="mt-[3px]"
                          type="checkbox"
                          checked={selected}
                          onChange={(event) => setDraftKnowledgeIds((prev) => (
                            event.target.checked ? [...prev, doc.id] : prev.filter((id) => id !== doc.id)
                          ))}
                        />
                        <span className="grid min-w-0 gap-1"><strong className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-ink">{doc.file_name}</strong></span>
                      </label>
                    );
                  })}
                  {!knowledgeDocuments.some((doc) => doc.status === 'success') && (
                    <div className={KNOWLEDGE_EMPTY}><strong>暂无可用知识库文档</strong><span>可稍后在知识库中导入后再生成目录。</span></div>
                  )}
                </div>
              </section>
            </div>
            <div className={DIALOG_ACTIONS}>
              <Dialog.Close asChild>
                <Button size="lg" variant="secondary">取消</Button>
              </Dialog.Close>
              <Button size="lg" type="button" onClick={() => { void saveConfigAndStart(); }} disabled={running || mutationLocked}>
                {outlineData ? '重新生成目录' : '开始生成'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export default OutlinePage;
