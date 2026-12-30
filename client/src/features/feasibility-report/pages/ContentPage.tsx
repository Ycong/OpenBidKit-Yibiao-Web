import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { MarkdownEditor, MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import { Badge, Button } from '../../../shared/ui/primitives';
import { cn } from '../../../shared/lib/cn';
import type { OutlineData, OutlineItem } from '../../../shared/types';
import { formatOutlineTitle } from '../../../shared/utils/outlineNumbering';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
import { DEFAULT_EXPORT_FORMAT } from '../../../shared/types/exportFormat';
import { buildExportFormatCssVars } from '../../../shared/utils/exportFormatCss';
import type { FeasibilityBackgroundTaskState } from '../types';
import { collectFeasibilityLeaves } from '../types';

interface ContentPageProps {
  outlineData: OutlineData | null;
  contentTask?: FeasibilityBackgroundTaskState;
  humanWritingTask?: FeasibilityBackgroundTaskState;
  generating: boolean;
  reviewing: boolean;
  locked: boolean;
  hasKeyParameters: boolean;
  onSave: (item: OutlineItem, content: string) => Promise<void>;
  onStart: (payload: { onlyMissing?: boolean; resume?: boolean }) => Promise<void>;
  onPause: () => Promise<void>;
}

type TreeStatus = 'idle' | 'running' | 'success' | 'error' | 'partial';

interface OutlineNodeMeta {
  status: TreeStatus;
  leafCount: number;
}

const statusLabels: Record<TreeStatus, string> = {
  idle: '待生成',
  running: '生成中',
  success: '已生成',
  error: '失败',
  partial: '部分生成',
};

const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';
const PAGE = 'relative grid h-full min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden';
const COMMAND_BAR = 'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-[18px] rounded-lg border border-line bg-surface px-6 py-[22px] shadow-[var(--yb-shadow)] max-[1100px]:grid-cols-1 max-[860px]:items-stretch';
const COMMAND_STRONG = 'my-[7px] block text-[24px] tracking-[-0.025em] text-ink';
const COMMAND_TEXT = 'm-0 text-ink-secondary';
const COMMAND_STATS = 'flex flex-wrap justify-end gap-2 max-[860px]:justify-start';
const COMMAND_STAT = 'inline-flex items-baseline gap-[5px] rounded-full border border-brand-subtle bg-brand-subtle px-[11px] py-[9px] text-xs font-extrabold text-ink-secondary';
const COMMAND_STAT_VALUE = 'm-0 text-base font-bold tracking-normal text-brand';
const COMMAND_ACTIONS = 'flex items-center gap-2.5 max-[860px]:justify-start';
const WORKSPACE = 'grid min-h-0 grid-cols-[360px_minmax(0,1fr)] overflow-hidden rounded-lg border border-line bg-surface shadow-[var(--yb-shadow)] max-[1100px]:grid-cols-1';
const OUTLINE_PANEL = 'grid min-w-0 min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] border-r border-line bg-surface max-[1100px]:border-r-0 max-[1100px]:border-b max-[1100px]:border-line';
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
const OUTLINE_LIST = 'overflow-auto p-4 max-[1100px]:max-h-[520px]';
const OUTLINE_ITEM = 'relative mb-2 grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg border border-transparent bg-transparent p-3 text-left transition-[background-color,border-color,box-shadow,color,transform] duration-[140ms] ease-[ease] hover:border-brand-subtle hover:bg-surface hover:shadow-[var(--yb-shadow-sm)]';
const OUTLINE_DOT = 'h-2.5 w-2.5 rounded-full bg-control shadow-[0_0_0_5px_var(--bg-surface-subtle)]';
const OUTLINE_TEXT = 'grid min-w-0 gap-1';
const OUTLINE_TEXT_STRONG = 'overflow-hidden text-ellipsis whitespace-nowrap text-sm text-ink';
const OUTLINE_TEXT_SMALL = 'overflow-hidden text-ellipsis whitespace-nowrap text-xs text-ink-muted';
const OUTLINE_EM = 'rounded-full bg-line px-2 py-[5px] text-xs font-extrabold not-italic text-ink-muted';
const READER_PANEL = 'grid min-w-0 min-h-0 grid-rows-[auto_minmax(0,1fr)]';
const READER_HEAD = 'flex items-start justify-between gap-[18px] border-b border-line px-6 py-5 max-[860px]:flex-col';
const READER_HEAD_STRONG = 'my-[7px] block text-[22px] tracking-[-0.02em] text-ink';
const READER_HEAD_TEXT = 'm-0 leading-[1.65] text-ink-secondary';
const READER_ACTIONS = 'flex flex-none items-center gap-2.5';
const OUTPUT_VIEWER = 'markdown-viewer export-format-preview min-h-0 max-h-none max-[1100px]:max-h-[520px]';

const STATUS_BADGE_TONE: Record<TreeStatus, 'neutral' | 'brand' | 'success' | 'warning' | 'danger'> = {
  idle: 'neutral',
  running: 'brand',
  success: 'success',
  error: 'danger',
  partial: 'warning',
};

const OUTLINE_DOT_TONE: Record<TreeStatus, string> = {
  idle: '',
  running: 'animate-pulse bg-brand shadow-[0_0_0_5px_var(--brand-subtle)]',
  success: 'bg-[var(--status-success)] shadow-[0_0_0_5px_var(--status-success-bg)]',
  error: 'bg-[var(--status-danger)] shadow-[0_0_0_5px_var(--status-danger-bg)]',
  partial: 'bg-[var(--status-warning)] shadow-[0_0_0_5px_var(--status-warning-bg)]',
};

const OUTLINE_EM_TONE: Record<TreeStatus, string> = {
  idle: '',
  running: 'bg-brand-subtle text-brand',
  success: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  error: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  partial: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
};

function getLeafStatus(
  item: OutlineItem,
  options: { running: boolean; failed: boolean; activeLeafTitle: string },
): TreeStatus {
  if (options.running && options.activeLeafTitle && item.title === options.activeLeafTitle) return 'running';
  if (item.content?.trim()) return 'success';
  if (options.failed && options.activeLeafTitle && item.title === options.activeLeafTitle) return 'error';
  return 'idle';
}

function getParentStatus(childStatuses: TreeStatus[]): TreeStatus {
  if (childStatuses.some((status) => status === 'running')) return 'running';
  if (childStatuses.every((status) => status === 'success')) return 'success';
  if (childStatuses.some((status) => status === 'error')) return 'error';
  if (childStatuses.some((status) => status === 'success' || status === 'partial')) return 'partial';
  return 'idle';
}

function buildOutlineMeta(
  items: OutlineItem[],
  options: { running: boolean; failed: boolean; activeLeafTitle: string },
) {
  const meta = new Map<string, OutlineNodeMeta>();

  function visit(item: OutlineItem): OutlineNodeMeta {
    if (!item.children?.length) {
      const nodeMeta = { status: getLeafStatus(item, options), leafCount: 1 };
      meta.set(item.id, nodeMeta);
      return nodeMeta;
    }

    const children = item.children.map(visit);
    const nodeMeta = {
      status: getParentStatus(children.map((child) => child.status)),
      leafCount: children.reduce((sum, child) => sum + child.leafCount, 0),
    };
    meta.set(item.id, nodeMeta);
    return nodeMeta;
  }

  items.forEach(visit);
  return meta;
}

function readContentPhase(task?: FeasibilityBackgroundTaskState) {
  const stats = task?.stats;
  if (!stats || typeof stats !== 'object' || !('phase' in stats)) return '';
  return String((stats as { phase?: string }).phase || '');
}

function ContentPage({
  outlineData,
  contentTask,
  humanWritingTask,
  generating,
  reviewing,
  locked,
  hasKeyParameters,
  onSave,
  onStart,
  onPause,
}: ContentPageProps) {
  const { showToast } = useToast();
  const [selectedItemId, setSelectedItemId] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState(true);
  const [statsCollapsed, setStatsCollapsed] = useState(false);
  const [pausePending, setPausePending] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormatConfig>(DEFAULT_EXPORT_FORMAT);
  const leaves = useMemo(() => collectFeasibilityLeaves(outlineData?.outline || []), [outlineData]);
  const selectedItem = useMemo(() => {
    const find = (items: OutlineItem[]): OutlineItem | null => {
      for (const item of items) {
        if (item.id === selectedItemId) return item;
        if (item.children?.length) {
          const found = find(item.children);
          if (found) return found;
        }
      }
      return null;
    };
    return outlineData?.outline ? find(outlineData.outline) : null;
  }, [outlineData, selectedItemId]);
  const generatedCount = leaves.filter((item) => item.content?.trim()).length;
  const pendingCount = Math.max(0, leaves.length - generatedCount);
  const contentPhase = readContentPhase(contentTask);
  const inReviewPhase = reviewing || contentPhase === 'human-writing';
  const pausing = pausePending || contentTask?.status === 'pausing';
  const running = generating || reviewing;
  const paused = !running && contentTask?.status === 'paused';
  const task = generating || paused || !reviewing ? contentTask : (humanWritingTask || contentTask);
  const progressLogs = task?.logs || [];
  const latestLog = progressLogs[progressLogs.length - 1] || '';
  const failed = task?.status === 'error';
  const selectedIsLeaf = Boolean(selectedItem && !selectedItem.children?.length);
  const progress = running
    ? Math.max(5, Math.min(99, Number(task?.progress || 0) || 5))
    : failed || paused
      ? Math.max(0, Math.min(99, Number(task?.progress || 0) || 0))
      : generatedCount && generatedCount === leaves.length
        ? 100
        : Math.max(0, Math.min(99, leaves.length ? Math.round((generatedCount / leaves.length) * 100) : Number(task?.progress || 0) || 0));
  const phaseLabel = inReviewPhase ? '审校' : '正文生成';
  const displayProgressLabel = inReviewPhase ? '审校统计' : '生成统计';
  const statusMessage = failed
    ? task?.error || latestLog || (inReviewPhase ? '自然化审校失败' : '正文生成失败')
    : latestLog || (paused
      ? '正文生成已暂停，可点击继续从中断处恢复。'
      : generatedCount === leaves.length && leaves.length
        ? `已生成 ${generatedCount} 个章节，可重新生成全文。`
        : generatedCount
          ? `已生成 ${generatedCount} / ${leaves.length} 个章节。`
          : '点击右上角“生成正文”后，后台会按叶子章节撰写并自动审校。');
  const activeLeafTitle = latestLog.match(/^正在(?:撰写|审校)：(.+)$/)?.[1] || '';
  const generationButtonLabel = pausing
    ? '正在暂停中...'
    : running
      ? '暂停'
      : paused
        ? '继续'
        : generatedCount === leaves.length && leaves.length
          ? '重新生成正文'
          : generatedCount > 0
            ? '继续生成正文'
            : '生成正文';
  const exportFormatPreviewStyle = useMemo<CSSProperties>(() => buildExportFormatCssVars(exportFormat), [exportFormat]);
  const outlineMeta = useMemo(
    () => buildOutlineMeta(outlineData?.outline || [], { running, failed, activeLeafTitle }),
    [activeLeafTitle, failed, outlineData, running],
  );

  useEffect(() => {
    if (!selectedItemId && leaves[0]) setSelectedItemId(leaves[0].id);
  }, [leaves, selectedItemId]);

  useEffect(() => {
    window.yibiao?.config.load()
      .then((config) => {
        const format = (config as { export_format?: ExportFormatConfig } | null)?.export_format;
        if (format) setExportFormat(format);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (contentTask?.status !== 'running') setPausePending(false);
  }, [contentTask?.status]);

  const startEditing = () => {
    if (!selectedItem || !selectedIsLeaf) return;
    setDraft(selectedItem.content || '');
    setEditing(true);
    setPreview(false);
  };

  const startContentGeneration = async (payload: { onlyMissing?: boolean; resume?: boolean }) => {
    try {
      await onStart(payload);
      showToast(payload.resume
        ? '已继续正文生成任务'
        : payload.onlyMissing
          ? '正文补写任务已在后台启动'
          : generatedCount === leaves.length && leaves.length
            ? '正文重新生成任务已在后台启动'
            : '正文生成任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动正文生成失败', 'error');
    }
  };

  const pauseContentGeneration = async () => {
    setPausePending(true);
    try {
      await onPause();
      showToast('正在暂停正文生成，当前 AI 请求完成后会停止调度新任务', 'info');
    } catch (error) {
      setPausePending(false);
      showToast(error instanceof Error ? error.message : '暂停正文生成失败', 'error');
    }
  };

  const handleGenerationButtonClick = () => {
    if (running) {
      void pauseContentGeneration();
      return;
    }
    if (paused) {
      void startContentGeneration({ resume: true, onlyMissing: true });
      return;
    }
    if (generatedCount === leaves.length && leaves.length) {
      void startContentGeneration({ onlyMissing: false });
      return;
    }
    void startContentGeneration({ onlyMissing: generatedCount > 0 });
  };

  const renderTree = (items: OutlineItem[], level = 0): ReactNode => items.map((item) => {
    const isLeaf = !item.children?.length;
    const meta = outlineMeta.get(item.id);
    const status = meta?.status || 'idle';
    const leafCount = meta?.leafCount || 0;
    const statusText = status === 'running'
      ? (inReviewPhase ? '审校中' : '生成中')
      : statusLabels[status];
    return (
      <div key={item.id} style={{ marginLeft: `${level * 4}px` }}>
        <button
          type="button"
          className={cn(
            OUTLINE_ITEM,
            selectedItemId === item.id && 'border-brand-subtle bg-surface shadow-[var(--yb-shadow-sm)]',
          )}
          onClick={() => { setSelectedItemId(item.id); setEditing(false); }}
        >
          <span className={cn(OUTLINE_DOT, OUTLINE_DOT_TONE[status])} aria-hidden="true" />
          <span className={OUTLINE_TEXT}>
            <strong className={OUTLINE_TEXT_STRONG}>{formatOutlineTitle(item.id, item.title, exportFormat.headings[Math.min(item.id.split('.').length - 1, 5)])}</strong>
            <small className={OUTLINE_TEXT_SMALL}>{isLeaf ? statusText : `${statusText} · ${leafCount} 个章节`}</small>
          </span>
          <em className={cn(OUTLINE_EM, OUTLINE_EM_TONE[status])}>{statusText}</em>
        </button>
        {item.children?.length ? renderTree(item.children, level + 1) : null}
      </div>
    );
  });

  const selectedStatus = selectedItem
    ? (outlineMeta.get(selectedItem.id)?.status || 'idle')
    : 'idle';
  const selectedContent = (editing ? draft : selectedItem?.content) || '';
  const selectedStatusText = selectedStatus === 'running'
    ? (inReviewPhase ? '审校中' : '生成中')
    : statusLabels[selectedStatus];

  if (!outlineData?.outline?.length) {
    return (
      <div className={PAGE}>
        <section className="markdown-empty-state min-h-0">
          <strong>暂无目录</strong>
          <p>请先完成报告目录和关键参数，再生成正文。</p>
        </section>
      </div>
    );
  }

  return (
    <div className={PAGE}>
      <section className={COMMAND_BAR}>
        <div>
          <span className={SECTION_KICKER}>STEP 06</span>
          <strong className={COMMAND_STRONG}>正文生成</strong>
          <p className={COMMAND_TEXT}>按叶子章节增量生成正文，完成后自动自然化审校。选址、工艺、环保、进度类章节会插入插图指引框。</p>
        </div>
        <div className={COMMAND_STATS} aria-label="正文生成统计">
          <span className={COMMAND_STAT}><strong className={COMMAND_STAT_VALUE}>{leaves.length}</strong> 个章节</span>
          <span className={COMMAND_STAT}><strong className={COMMAND_STAT_VALUE}>{generatedCount}</strong> 已生成</span>
          {pendingCount > 0 && <span className={COMMAND_STAT}><strong className={COMMAND_STAT_VALUE}>{pendingCount}</strong> 待生成</span>}
        </div>
        <div className={COMMAND_ACTIONS}>
          <Button size="lg"
            type="button"
            onClick={handleGenerationButtonClick}
            disabled={pausing || !leaves.length || !hasKeyParameters}
          >
            {generationButtonLabel}
          </Button>
        </div>
      </section>

      <section className={WORKSPACE}>
        <aside className={OUTLINE_PANEL}>
          <div className={RESULT_HEAD}>
            <strong className={RESULT_HEAD_STRONG}>报告目录</strong>
            <span className={RESULT_HEAD_SPAN}>{leaves.length} 个章节</span>
          </div>
          <div className={cn(STATS, statsCollapsed && 'gap-0')}>
            <button className={STATS_BUTTON} type="button" onClick={() => setStatsCollapsed((prev) => !prev)} aria-expanded={!statsCollapsed}>
              <span className={STATS_LABEL}>{displayProgressLabel}</span>
              <strong className={STATS_VALUE}>{generatedCount}/{leaves.length}</strong>
              <em className={STATS_TOGGLE}>{statsCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!statsCollapsed && (
              <div className={STATS_BODY}>
                <div className="relative h-2.5 overflow-hidden rounded-full bg-brand-subtle" aria-label={`${phaseLabel}进度 ${progress}%`}>
                  <span
                    className="block h-full rounded-[inherit] bg-surface transition-[width] duration-[180ms] ease-[ease]"
                    style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
                  />
                </div>
                <p className={STATS_MESSAGE}>{statusMessage}</p>
                {failed && <small className={STATS_ERROR}>{task?.error || latestLog || (inReviewPhase ? '自然化审校失败' : '正文生成失败')}</small>}
              </div>
            )}
          </div>
          <div className={OUTLINE_LIST}>
            {renderTree(outlineData.outline)}
          </div>
        </aside>

        <article className={READER_PANEL}>
          <div className={READER_HEAD}>
            <div>
              <span className={SECTION_KICKER}>正文内容</span>
              <strong className={READER_HEAD_STRONG}>{selectedItem ? `${selectedItem.id} ${selectedItem.title}` : '选择章节'}</strong>
              <p className={READER_HEAD_TEXT}>{selectedItem?.description || '选择左侧目录项查看生成正文。'}</p>
            </div>
            <div className={READER_ACTIONS}>
              <Badge tone={STATUS_BADGE_TONE[selectedStatus]}>{selectedStatusText}</Badge>
              {editing ? (
                <>
                  <Button size="lg" type="button" variant={preview ? 'secondary' : 'primary'} onClick={() => setPreview((value) => !value)}>
                    {preview ? '编辑' : '预览'}
                  </Button>
                  <Button size="lg"
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      if (!selectedItem) return;
                      void onSave(selectedItem, draft).then(() => setEditing(false));
                    }}
                  >保存</Button>
                  <Button size="lg" type="button" variant="secondary" onClick={() => setEditing(false)}>取消</Button>
                </>
              ) : (
                <Button size="lg" type="button" variant="secondary" onClick={startEditing} disabled={!selectedIsLeaf || locked}>编辑</Button>
              )}
            </div>
          </div>
          {selectedIsLeaf && editing && !preview ? (
            <MarkdownEditor
              value={draft}
              onChange={setDraft}
              disabled={locked}
              placeholder="输入 Markdown 正文..."
              fullscreenTitle={selectedItem?.title || '编辑章节'}
            />
          ) : selectedIsLeaf && selectedContent.trim() ? (
            <MarkdownFullscreenViewer
              className={OUTPUT_VIEWER}
              style={exportFormatPreviewStyle}
              title={selectedItem ? `${selectedItem.id} ${selectedItem.title}全屏查看` : '正文预览全屏查看'}
            >
              <MarkdownRenderer allowRawHtml={false}>{selectedContent}</MarkdownRenderer>
            </MarkdownFullscreenViewer>
          ) : selectedIsLeaf ? (
            <div className="markdown-empty-state min-h-0">
              <strong>{selectedStatus === 'error' ? (task?.error || '正文生成失败') : selectedStatus === 'running' ? (inReviewPhase ? '正在审校此章节' : '正在生成此章节') : '正文待生成'}</strong>
              <p>{selectedStatus === 'running'
                ? '模型返回内容后会显示在这里。'
                : paused
                  ? '任务已暂停，可先导出当前内容或点击继续。'
                  : running
                    ? '当前正在处理其他章节，完成后会更新这里的状态。'
                    : '点击右上角生成正文后，后台会按叶子章节撰写并自动审校。'}</p>
            </div>
          ) : (
            <div className="markdown-empty-state min-h-0">
              <strong>当前是目录分组</strong>
              <p>该目录下包含 {selectedItem ? (outlineMeta.get(selectedItem.id)?.leafCount || 0) : 0} 个章节，请选择叶子章节查看具体正文。</p>
            </div>
          )}
        </article>
      </section>
    </div>
  );
}

export default ContentPage;
