// 暗标检查任务进度：服务端持久化到项目 state.json，并通过 SSE 广播给当前页面。
// 检查/复核/修复/提取共用同一结构；同一项目同一类任务同时只允许一个实例。
// P1-3：支持 AbortSignal（传给 OpenXmlHelper/Agent 调用）与 cancelBlindCheckTask 真取消，
// 并提供 onStart 回调让路由立即返回初始任务态（后台继续执行，SSE 推送进度）。
import crypto from 'node:crypto';
import { eventBus } from '../events/bus';
import { saveBlindCheckTask } from './store';
import {
  isBlindCheckTaskActive,
  markBlindCheckTaskActive,
  unmarkBlindCheckTaskActive,
  type BlindCheckTaskField,
} from './taskRegistry';
import type { BlindCheckTaskState } from './types';

const MAX_LOGS = 200;
const ALL_TASK_FIELDS: BlindCheckTaskField[] = ['checkTask', 'reviewTask', 'fixTask', 'extractionTask'];
const activeControllers = new Map<string, AbortController>();

export interface BlindCheckTaskEvent {
  field: BlindCheckTaskField;
  task: BlindCheckTaskState;
}

export interface BlindCheckTaskContext {
  /** 取消信号：OpenXmlHelper/Agent/AI 调用应透传或在阶段边界检查。 */
  signal: AbortSignal;
  update(progress?: number, log?: string): Promise<void>;
  log(message: string): void;
  success(log?: string, stats?: BlindCheckTaskState['stats']): Promise<void>;
  fail(error: string, log?: string): Promise<void>;
}

export interface RunBlindCheckTaskOptions {
  /** 任务对象创建后同步回调（路由据此立即返回初始任务态）。 */
  onStart?: (task: BlindCheckTaskState) => void;
}

function taskKey(projectId: number, field: BlindCheckTaskField): string {
  return `${projectId}:${field}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error || '未知错误');
}

/** 取消当前项目正在运行的暗标任务（可指定某一类）；返回被取消的任务字段。 */
export function cancelBlindCheckTask(projectId: number, field?: BlindCheckTaskField): BlindCheckTaskField[] {
  const targets = field ? [field] : ALL_TASK_FIELDS;
  const cancelled: BlindCheckTaskField[] = [];
  for (const target of targets) {
    const controller = activeControllers.get(taskKey(projectId, target));
    if (!controller || controller.signal.aborted) continue;
    controller.abort(new Error('任务已取消'));
    cancelled.push(target);
  }
  return cancelled;
}

/** 该项目的某类暗标任务是否正在被取消。 */
export function isBlindCheckTaskCancelled(projectId: number, field: BlindCheckTaskField): boolean {
  const controller = activeControllers.get(taskKey(projectId, field));
  return Boolean(controller?.signal.aborted);
}

function appendLog(task: BlindCheckTaskState, message: string | undefined): void {
  const text = String(message || '').trim().slice(0, 500);
  if (!text) return;
  if (task.logs[task.logs.length - 1] === text) return;
  task.logs.push(text);
  if (task.logs.length > MAX_LOGS) task.logs.splice(0, task.logs.length - MAX_LOGS);
}

function emitTask(projectId: number, field: BlindCheckTaskField, task: BlindCheckTaskState): void {
  eventBus.emit(String(projectId), 'blind-check', { field, task: { ...task, logs: [...task.logs] } } satisfies BlindCheckTaskEvent);
}

/** 运行一个带进度、日志与取消信号的暗标任务；异常会记录到任务并继续向上抛出。 */
export async function runBlindCheckTask<T>(
  projectId: number,
  field: BlindCheckTaskField,
  initialLog: string,
  run: (ctx: BlindCheckTaskContext) => Promise<T>,
  options: RunBlindCheckTaskOptions = {},
): Promise<T> {
  if (isBlindCheckTaskActive(projectId, field)) {
    const error = new Error('当前已有同类任务正在运行，请稍候再试') as Error & { code?: string };
    error.code = 'TASK_ACTIVE';
    throw error;
  }
  markBlindCheckTaskActive(projectId, field);
  const key = taskKey(projectId, field);
  const controller = new AbortController();
  activeControllers.set(key, controller);
  const timestamp = new Date().toISOString();
  const task: BlindCheckTaskState = {
    task_id: `${field}-${crypto.randomUUID()}`,
    type: `blind-check-${field.replace(/Task$/, '')}`,
    status: 'running',
    progress: 0,
    logs: [],
    started_at: timestamp,
    updated_at: timestamp,
  };
  appendLog(task, initialLog);
  let finished = false;
  let chain: Promise<void> = Promise.resolve();

  const enqueue = (mutate: () => void): Promise<void> => {
    const operation = chain.then(async () => {
      if (finished) return;
      mutate();
      task.updated_at = new Date().toISOString();
      await saveBlindCheckTask(projectId, field, { ...task, logs: [...task.logs] });
      emitTask(projectId, field, task);
    });
    chain = operation.catch(() => undefined);
    return operation;
  };

  const ctx: BlindCheckTaskContext = {
    signal: controller.signal,
    update(progress, log) {
      return enqueue(() => {
        if (typeof progress === 'number' && Number.isFinite(progress)) {
          task.progress = Math.max(0, Math.min(100, Math.round(progress)));
        }
        appendLog(task, log);
      });
    },
    log(message) {
      void enqueue(() => appendLog(task, message)).catch(() => undefined);
    },
    async success(log, stats) {
      await enqueue(() => {
        finished = true;
        task.status = 'success';
        task.progress = 100;
        task.error = undefined;
        if (stats) task.stats = stats;
        appendLog(task, log);
      });
    },
    async fail(error, log) {
      const cancelled = controller.signal.aborted;
      const message = cancelled ? '任务已取消' : errorMessage(error);
      await enqueue(() => {
        finished = true;
        task.status = 'error';
        task.error = message;
        appendLog(task, cancelled ? '任务已取消。' : (log || message));
      });
    },
  };

  try {
    options.onStart?.({ ...task, logs: [...task.logs] });
    await enqueue(() => undefined);
    const result = await run(ctx);
    if (controller.signal.aborted) {
      const cancelled = new Error('任务已取消') as Error & { code?: string };
      cancelled.code = 'TASK_CANCELLED';
      throw cancelled;
    }
    if (!finished) await ctx.success();
    await chain;
    return result;
  } catch (error) {
    const aborted = controller.signal.aborted;
    const message = aborted ? '任务已取消' : errorMessage(error);
    try {
      await ctx.fail(message, aborted ? '任务已取消。' : undefined);
      await chain;
    } catch {
      /* 任务状态写入失败不应覆盖原始异常 */
    }
    if (aborted) {
      const cancelled = new Error('任务已取消') as Error & { code?: string };
      cancelled.code = 'TASK_CANCELLED';
      throw cancelled;
    }
    throw error;
  } finally {
    activeControllers.delete(key);
    unmarkBlindCheckTaskActive(projectId, field);
  }
}
