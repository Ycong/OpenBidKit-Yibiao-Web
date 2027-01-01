import { useEffect, useRef, useState } from 'react';
import { MarkdownEditor, MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import { Button } from '../../../shared/ui/primitives';
import { cn } from '../../../shared/lib/cn';
import type { FeasibilityBackgroundTaskState } from '../types';

const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';
const COMMAND_BAR = 'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-[18px] rounded-lg border border-line bg-surface px-6 py-[22px] shadow-[0_1px_2px_rgba(15,23,42,0.04)] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch';
const WORKSPACE = 'grid h-[calc(100vh_-_248px)] min-h-[380px] flex-none grid-cols-[minmax(220px,280px)_minmax(0,1fr)] overflow-hidden rounded-lg border border-line bg-surface shadow-[0_1px_2px_rgba(15,23,42,0.04)] max-[900px]:grid-cols-1';
const SIDE_PANEL = 'grid h-full min-w-0 min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] border-r border-line bg-surface max-[1100px]:border-r-0 max-[1100px]:border-b max-[1100px]:border-line';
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
const READER = 'grid h-full min-w-0 min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden';
const READER_HEAD = 'flex items-start justify-between gap-[18px] border-b border-line px-6 py-5';
const READER_HEAD_STRONG = 'my-[7px] block text-[22px] tracking-[-0.02em] text-ink';
const READER_HEAD_TEXT = 'm-0 leading-[1.65] text-ink-secondary';
const READER_ACTIONS = 'flex flex-none items-center gap-2.5';
const EDITOR_GRID = 'grid min-h-0 grid-cols-[minmax(0,1fr)_minmax(320px,0.9fr)] overflow-hidden max-[1100px]:grid-cols-1';
const EDIT_PANE = 'grid min-w-0 min-h-0 grid-rows-[minmax(0,1fr)] overflow-hidden border-r border-line max-[1100px]:border-r-0 max-[1100px]:border-b max-[1100px]:border-line';
const PREVIEW_PANE = 'markdown-viewer min-h-0 max-h-none overflow-auto px-6 pt-[22px] pb-7 max-[1100px]:max-h-[520px]';

interface ParametersPageProps {
  keyParametersMarkdown: string;
  task?: FeasibilityBackgroundTaskState;
  running: boolean;
  saving: boolean;
  dirty: boolean;
  hasOutline: boolean;
  onChange: (value: string) => void;
  onSave: () => Promise<void>;
  onStart: () => Promise<void>;
}

function formatDuration(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function ParametersPage({
  keyParametersMarkdown,
  task,
  running,
  saving,
  dirty,
  hasOutline,
  onChange,
  onSave,
  onStart,
}: ParametersPageProps) {
  const { showToast } = useToast();
  const [progressCollapsed, setProgressCollapsed] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const logListRef = useRef<HTMLDivElement | null>(null);
  const progressLogs = task?.logs || [];
  const latestLog = progressLogs[progressLogs.length - 1] || '';
  const failed = task?.status === 'error';
  const hasContent = Boolean(keyParametersMarkdown.trim());
  const progress = running
    ? Math.max(5, Math.min(99, Number(task?.progress || 0) || 5))
    : failed
      ? Math.max(0, Math.min(99, Number(task?.progress || 0) || 0))
      : hasContent || task?.status === 'success'
        ? 100
        : 0;
  const statusMessage = failed
    ? task?.error || latestLog || '生成失败，请重试。'
    : latestLog || (hasOutline ? '点击“生成关键参数”后，后台会整理编制口径。' : '请先完成报告目录。');
  const startedAt = task?.started_at ? Date.parse(task.started_at) : NaN;
  const updatedAt = task?.updated_at ? Date.parse(task.updated_at) : NaN;
  const elapsedText = running && Number.isFinite(startedAt) ? `已运行 ${formatDuration(nowTick - startedAt)}` : '';
  const staleText = running && Number.isFinite(updatedAt) ? `最近更新 ${Math.floor(Math.max(0, nowTick - updatedAt) / 1000)} 秒前` : '';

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

  const copyParameters = async () => {
    if (!keyParametersMarkdown.trim()) {
      showToast('当前没有可复制的内容', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(keyParametersMarkdown);
      showToast('关键参数内容已复制', 'success');
    } catch {
      showToast('复制失败，请手动选择文本复制', 'error');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto [&>*]:flex-none">
      <section className={COMMAND_BAR}>
        <div>
          <span className={SECTION_KICKER}>STEP 05</span>
          <strong className="my-[7px] block text-[24px] tracking-[-0.025em] text-ink">关键参数</strong>
          <p className="m-0 text-ink-secondary">请重点核对“【待补充】”和“【待确认】”。保存修改后，旧正文会被清空以避免使用过期参数。本步骤不自动计算 NPV、IRR、回收期。</p>
        </div>
        <div>
          <Button size="lg" onClick={() => { void onStart(); }} disabled={running || !hasOutline}>
            {running ? '生成中...' : hasContent ? '重新生成' : '生成关键参数'}
          </Button>
        </div>
      </section>

      <section className={WORKSPACE}>
        <aside className={SIDE_PANEL}>
          <div className={RESULT_HEAD}>
            <strong className={RESULT_HEAD_STRONG}>生成过程</strong>
            <span className={RESULT_HEAD_SPAN}>{running ? '进行中' : failed ? '失败' : hasContent ? '已完成' : '等待开始'}</span>
          </div>
          <div className={cn(STATS, progressCollapsed && 'gap-0')}>
            <button className={STATS_BUTTON} type="button" onClick={() => setProgressCollapsed((prev) => !prev)} aria-expanded={!progressCollapsed}>
              <span className={STATS_LABEL}>生成进度</span>
              <strong className={STATS_VALUE}>{progress}%</strong>
              <em className={STATS_TOGGLE}>{progressCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!progressCollapsed && (
              <div className={STATS_BODY}>
                <div className="relative h-2.5 overflow-hidden rounded-full bg-brand-subtle" aria-label={`关键参数进度 ${progress}%`}>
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
                {failed && <small className={STATS_ERROR}>{task?.error || latestLog || '生成失败，请重试。'}</small>}
              </div>
            )}
          </div>
          <div className={LOG_LIST} ref={logListRef}>
            {progressLogs.length ? progressLogs.map((item, index) => (
              <p
                className={cn(LOG_ITEM, index === progressLogs.length - 1 && 'border-brand-subtle text-ink shadow-sm')}
                key={`${item}-${index}`}
              >
                {item}
              </p>
            )) : <p className={LOG_ITEM}>等待生成任务启动。</p>}
          </div>
        </aside>

        <article className={READER}>
          <div className={READER_HEAD}>
            <div>
              <span className={SECTION_KICKER}>编制口径</span>
              <strong className={READER_HEAD_STRONG}>关键参数</strong>
              <p className={READER_HEAD_TEXT}>可直接编辑。请重点核对“【待补充】”和“【待确认】”。保存修改后，旧正文会被清空。</p>
            </div>
            <div className={READER_ACTIONS}>
              <Button size="lg" variant="secondary" onClick={() => { void copyParameters(); }} disabled={!hasContent}>复制</Button>
              <Button size="lg"
                onClick={() => { void onSave(); }}
                disabled={!dirty || running || saving || !hasContent}
              >
                {saving ? '保存中...' : '保存'}
              </Button>
            </div>
          </div>

          {hasContent ? (
            <div className={EDITOR_GRID}>
              <div className={EDIT_PANE}>
                <MarkdownEditor
                  className="h-full min-h-0"
                  value={keyParametersMarkdown}
                  onChange={onChange}
                  disabled={running || saving}
                  placeholder="生成后可在这里核对关键参数与编制口径。"
                  fullscreenTitle="编辑关键参数"
                />
              </div>
              <MarkdownFullscreenViewer className={PREVIEW_PANE} title="关键参数全屏预览">
                <MarkdownRenderer allowRawHtml={false}>{keyParametersMarkdown}</MarkdownRenderer>
              </MarkdownFullscreenViewer>
            </div>
          ) : (
            <div className="markdown-empty-state min-h-0 overflow-auto">
              <strong>等待关键参数</strong>
              <p>{hasOutline ? '点击“生成关键参数”后，后台会整理编制口径。' : '请先完成报告目录。'}</p>
            </div>
          )}
        </article>
      </section>
    </div>
  );
}

export default ParametersPage;
