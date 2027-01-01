import { useEffect, useRef } from 'react';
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

interface AnalysisPageProps {
  analysisMarkdown: string;
  task?: FeasibilityBackgroundTaskState;
  running: boolean;
  saving: boolean;
  dirty: boolean;
  onChange: (value: string) => void;
  onSave: () => Promise<void>;
  onStart: () => Promise<void>;
}

function AnalysisPage({ analysisMarkdown, task, running, saving, dirty, onChange, onSave, onStart }: AnalysisPageProps) {
  const { showToast } = useToast();
  const progress = Number(task?.progress || 0);
  const progressLogs = task?.logs || [];
  const latestLog = progressLogs[progressLogs.length - 1] || '';
  const failed = task?.status === 'error';
  const hasContent = Boolean(analysisMarkdown.trim());
  const logListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (logListRef.current) {
      logListRef.current.scrollTop = logListRef.current.scrollHeight;
    }
  }, [progressLogs.length]);

  const copyAnalysis = async () => {
    if (!analysisMarkdown.trim()) {
      showToast('当前没有可复制的内容', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(analysisMarkdown);
      showToast('资料分析内容已复制', 'success');
    } catch {
      showToast('复制失败，请手动选择文本复制', 'error');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto [&>*]:flex-none">
      <section className={COMMAND_BAR}>
        <div>
          <span className={SECTION_KICKER}>STEP 03</span>
          <strong className="my-[7px] block text-[24px] tracking-[-0.025em] text-ink">资料分析</strong>
          <p className="m-0 text-ink-secondary">后台会按九个板块提取事实；无附件时按项目参数分析。</p>
        </div>
        <div>
          <Button size="lg" onClick={() => { void onStart(); }} disabled={running}>
            {running ? '分析中...' : hasContent ? '重新分析' : '开始分析'}
          </Button>
        </div>
      </section>

      <section className={WORKSPACE}>
        <aside className={SIDE_PANEL}>
          <div className={RESULT_HEAD}>
            <strong className={RESULT_HEAD_STRONG}>生成过程</strong>
            <span className={RESULT_HEAD_SPAN}>{running ? '进行中' : failed ? '失败' : hasContent ? '已完成' : '等待开始'}</span>
          </div>
          <div className={STATS}>
            <div className="relative h-2.5 overflow-hidden rounded-full bg-brand-subtle" aria-label={`资料分析进度 ${progress}%`}>
              <span
                className="block h-full rounded-[inherit] bg-surface transition-[width] duration-[180ms] ease-[ease]"
                style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
              />
            </div>
            <p>{failed ? task?.error || latestLog || '分析失败，请重试。' : latestLog || '点击“开始分析”后，后台会提取项目事实。'}</p>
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
              <span className={SECTION_KICKER}>分析结果</span>
              <strong className={READER_HEAD_STRONG}>资料事实</strong>
              <p className={READER_HEAD_TEXT}>可直接编辑；保存后会清空后续目录、关键参数和正文。</p>
            </div>
            <div className={READER_ACTIONS}>
              <Button size="lg" variant="secondary" onClick={() => { void copyAnalysis(); }} disabled={!hasContent}>复制</Button>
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
                  value={analysisMarkdown}
                  onChange={onChange}
                  disabled={running || saving}
                  placeholder="分析完成后可在这里编辑事实摘要。"
                  fullscreenTitle="编辑资料分析"
                />
              </div>
              <MarkdownFullscreenViewer className={PREVIEW_PANE} title="资料分析全屏预览">
                <MarkdownRenderer allowRawHtml={false}>{analysisMarkdown}</MarkdownRenderer>
              </MarkdownFullscreenViewer>
            </div>
          ) : (
            <div className="markdown-empty-state min-h-0 overflow-auto">
              <strong>等待资料分析</strong>
              <p>点击“开始分析”后，后台会提取项目事实。</p>
            </div>
          )}
        </article>
      </section>
    </div>
  );
}

export default AnalysisPage;
