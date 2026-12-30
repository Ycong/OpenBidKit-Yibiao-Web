import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import type { BackgroundTaskState } from '../types';
import { Button } from '../../../shared/ui/primitives';
import { useToast } from '../../../shared/ui';

interface AiAdjustmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  placeholder: string;
  examples?: string[];
  task?: BackgroundTaskState;
  onStart: (requirement: string) => Promise<void>;
  onCancel: () => Promise<void>;
}

export default function AiAdjustmentDialog({
  open,
  onOpenChange,
  title,
  description,
  placeholder,
  examples = [],
  task,
  onStart,
  onCancel,
}: AiAdjustmentDialogProps) {
  const { showToast } = useToast();
  const [requirement, setRequirement] = useState('');
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const running = task?.status === 'running' || starting;
  const failed = task?.status === 'error';
  const succeeded = task?.status === 'success';
  const adjustment = task?.stats?.adjustment;
  const summary = adjustment?.summary || '';
  const latestLog = task?.logs?.[task.logs.length - 1] || '';
  const progress = running
    ? Math.max(5, Math.min(99, task?.progress || 5))
    : failed
      ? Math.max(0, Math.min(99, task?.progress || 0))
      : succeeded
        ? 100
        : 0;

  useEffect(() => {
    if (!starting) return;
    if (task?.status && task.status !== 'running') setStarting(false);
  }, [starting, task?.status]);

  const handleStart = async () => {
    const value = requirement.trim();
    if (!value) {
      showToast('请填写调整要求', 'info');
      return;
    }
    try {
      setStarting(true);
      await onStart(value);
    } catch (error) {
      setStarting(false);
      showToast(error instanceof Error ? error.message : '启动 AI 调整任务失败', 'error');
    }
  };

  const handleCancel = async () => {
    if (cancelling) return;
    try {
      setCancelling(true);
      await onCancel();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '取消 AI 调整任务失败', 'error');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[103] grid max-h-[min(760px,calc(100vh-40px))] w-[min(760px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_minmax(0,1fr)_auto] gap-4 overflow-hidden rounded-[10px] border border-line bg-surface p-6 text-ink shadow-[var(--yb-shadow-lg)]">
          <div className="grid gap-1.5">
            <Dialog.Title className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-ink">{title}</Dialog.Title>
            <Dialog.Description className="m-0 text-[13px] leading-[1.65] text-ink-secondary">{description}</Dialog.Description>
          </div>

          <div className="grid min-h-0 content-start gap-3 overflow-auto pr-1">
            <div className="grid gap-2 rounded-lg border border-line bg-surface p-4">
              <label className="grid gap-2">
                <span className="text-xs font-extrabold text-ink-secondary">调整要求</span>
                <textarea
                  className="min-h-[110px] w-full resize-y rounded-lg border border-line bg-surface px-3 py-2.5 text-[13px] leading-[1.7] text-ink outline-none focus:border-brand/45 focus:ring-[3px] focus:ring-brand-subtle disabled:opacity-60"
                  value={requirement}
                  onChange={(event) => setRequirement(event.target.value)}
                  placeholder={placeholder}
                  disabled={running}
                  aria-label={`${title}调整要求`}
                />
              </label>
              {examples.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-ink-muted">示例：</span>
                  {examples.map((example) => (
                    <button
                      key={example}
                      type="button"
                      className="rounded-full border border-brand-subtle bg-brand-subtle px-2.5 py-1 text-xs text-brand disabled:opacity-50"
                      onClick={() => setRequirement(example)}
                      disabled={running}
                    >
                      {example}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {(running || task) && (
              <div className="grid gap-2.5 rounded-lg border border-line bg-surface-subtle p-4" aria-live="polite">
                <div className="flex items-center justify-between gap-3">
                  <strong className="text-[13px] text-ink">
                    {running ? 'AI 正在调整…' : failed ? '调整失败' : succeeded ? '调整完成' : '最近一次调整'}
                  </strong>
                  <span className={`text-xs font-extrabold ${failed ? 'text-[var(--status-danger)]' : 'text-brand'}`}>{progress}%</span>
                </div>
                <div
                  className="relative h-2.5 overflow-hidden rounded-full bg-brand-subtle"
                  role="progressbar"
                  aria-label={`${title}进度 ${progress}%`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progress}
                >
                  <span
                    className={`block h-full rounded-full transition-[width] duration-200 ${failed ? 'bg-[var(--status-danger)]' : 'bg-brand'}`}
                    style={{ width: `${Math.max(progress, running ? 5 : 0)}%` }}
                  />
                </div>
                {task?.logs?.length ? (
                  <div className="grid max-h-[140px] gap-1 overflow-auto rounded-lg border border-line bg-surface p-3 text-xs leading-[1.65] text-ink-secondary">
                    {task.logs.slice(-8).map((log, index) => (
                      <p className="m-0" key={`${index}-${log.slice(0, 24)}`}>{log}</p>
                    ))}
                  </div>
                ) : null}
                {failed && (task?.error || latestLog) && (
                  <p className="m-0 rounded-lg border border-[color:var(--status-danger)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs leading-[1.6] text-[var(--status-danger)]">
                    {task?.error || latestLog}
                  </p>
                )}
                {succeeded && (summary || latestLog) && (
                  <div className="grid gap-1 rounded-lg border border-[color:var(--status-success)] bg-[var(--status-success-bg)] p-3 text-xs leading-[1.65] text-ink-secondary">
                    <strong className="text-[var(--status-success)]">变更摘要</strong>
                    <p className="m-0 text-ink">{summary || latestLog}</p>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line pt-3.5">
            <Dialog.Close asChild>
              <Button variant="secondary" size="lg" type="button">关闭</Button>
            </Dialog.Close>
            {running && (
              <Button variant="secondary" size="lg" type="button" onClick={() => void handleCancel()} disabled={cancelling}>
                {cancelling ? '正在取消...' : '取消调整'}
              </Button>
            )}
            <Button variant="primary" size="lg" type="button" onClick={() => void handleStart()} disabled={running || !requirement.trim()}>
              {running ? 'AI 调整中...' : task ? '重新调整' : '开始调整'}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
