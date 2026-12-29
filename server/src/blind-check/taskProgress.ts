// 暗标检查任务进度：服务端持久化到项目 state.json，并通过 SSE 广播给当前页面。
// 检查/复核/修复/提取共用同一结构；同一项目同一类任务同时只允许一个实例。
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

export interface BlindCheckTaskEvent {
  field: BlindCheckTaskField;
  task: BlindCheckTaskState;
}

export interface BlindCheckTaskContext {
  update(progress?: number, log?: string): Promise<void>;
  log(message: string): void;
  success(log?: string, stats?: BlindCheckTaskState['stats']): Promise<void>;
  fail(error: string, log?: string): Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error || '未知错误');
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

/** 运行一个带进度与日志的暗标任务；异常会记录到任务并继续向上抛出。 */
export async function runBlindCheckTask<T>(
  projectId: number,
  field: BlindCheckTaskField,
  initialLog: string,
  run: (ctx: BlindCheckTaskContext) => Promise<T>,
): Promise<T> {
  if (isBlindCheckTaskActive(projectId, field)) {
    throw new Error('当前已有同类任务正在运行，请稍候再试');
  }
  markBlindCheckTaskActive(projectId, field);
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
      await enqueue(() => {
        finished = true;
        task.status = 'error';
        task.error = errorMessage(error);
        appendLog(task, log || task.error);
      });
    },
  };

  try {
    await enqueue(() => undefined);
    const result = await run(ctx);
    if (!finished) await ctx.success();
    await chain;
    return result;
  } catch (error) {
    try {
      await ctx.fail(errorMessage(error));
      await chain;
    } catch {
      /* 任务状态写入失败不应覆盖原始异常 */
    }
    throw error;
  } finally {
    unmarkBlindCheckTaskActive(projectId, field);
  }
}
