// 任务进度/日志上报助手：把 runner 内的阶段日志串行写库并广播（updateTask 已内置 SSE）。
// 串行化避免并发 updateTask 造成旧日志覆盖新日志或晚于失败状态落库。
import type { BackgroundTaskState, UpdateTaskFn } from '../types';

export interface TaskProgressReporter {
  /** 追加一条日志并广播一次运行中状态（同一消息不会重复追加）。 */
  publish(message: string, progress?: number): void;
  /** 等待已排队的进度写入完成。 */
  flush(): Promise<void>;
  /** 等待排队写入后落最终成功态。 */
  finish(message: string, extra?: Partial<BackgroundTaskState>): Promise<BackgroundTaskState>;
}

export function createTaskProgress(
  updateTask: UpdateTaskFn,
  initialLog: string,
  initialProgress = 0,
): TaskProgressReporter {
  let logs = initialLog ? [initialLog] : [];
  let progress = Math.max(0, Math.min(100, Math.round(initialProgress)));
  let chain: Promise<unknown> = Promise.resolve();

  const publish = (message: string, nextProgress = progress): void => {
    const text = String(message || '').trim();
    if (text && text !== logs[logs.length - 1]) logs = [...logs, text];
    if (Number.isFinite(nextProgress)) progress = Math.max(progress, Math.min(100, Math.round(nextProgress)));
    const snapLogs = [...logs];
    const snapProgress = progress;
    chain = chain
      .then(() => updateTask({ status: 'running', progress: snapProgress, logs: snapLogs }, true))
      .catch(() => undefined);
  };

  return {
    publish,
    async flush(): Promise<void> {
      await chain;
    },
    async finish(message: string, extra: Partial<BackgroundTaskState> = {}): Promise<BackgroundTaskState> {
      const text = String(message || '').trim();
      if (text && text !== logs[logs.length - 1]) logs = [...logs, text];
      await chain;
      return updateTask({
        status: 'success',
        progress: 100,
        error: undefined,
        ...extra,
        logs: [...logs],
      }, true);
    },
  };
}

export function createTaskCancelledError(message = '任务已取消'): Error {
  const error = new Error(message) as Error & { code?: string };
  error.code = 'TASK_CANCELLED';
  return error;
}
