// 可研后台任务编排：与桌面 tasks:* 对齐的 fire-and-forget 长任务。
// 每个项目同时只允许一个可研任务；状态持久化在 state.json，更新经 SSE 'feasibility-report' 广播整份状态。
// 暂停仅支持正文生成：当前 AI 请求完成并落盘后停止调度后续章节，可稍后从中断处继续。
import crypto from 'node:crypto';
import { eventBus } from '../events/bus';
import {
  loadFeasibilityState,
  updateFeasibilityState,
} from './store';
import {
  cancelFeasibilityTasks,
  getActiveFeasibilityTask,
  removeActiveFeasibilityTask,
  setActiveFeasibilityTask,
  type ActiveFeasibilityTask,
} from './taskRegistry';
import {
  TASK_FIELD_LABELS,
  TASK_FIELD_TYPES,
  type FeasibilityReportState,
  type FeasibilityTaskEvent,
  type FeasibilityTaskField,
  type FeasibilityTaskState,
  type FeasibilityTaskStatus,
  type FeasibilityTaskType,
} from './types';

const MAX_LOGS = 200;

export class FeasibilityTaskCancelledError extends Error {
  constructor(message = '可研任务已取消') {
    super(message);
    this.name = 'FeasibilityTaskCancelledError';
  }
}

export function errorMessage(error: unknown, fallback = '未知错误'): string {
  return error instanceof Error && error.message ? error.message : String(error || fallback);
}

export function appendFeasibilityLog(task: FeasibilityTaskState, message: string | undefined): void {
  const text = String(message || '').trim().slice(0, 500);
  if (!text) return;
  if (task.logs[task.logs.length - 1] === text) return;
  task.logs.push(text);
  if (task.logs.length > MAX_LOGS) task.logs.splice(0, task.logs.length - MAX_LOGS);
}

export function emitFeasibilityTaskEvent(projectId: number, field: FeasibilityTaskField, task: FeasibilityTaskState, state: FeasibilityReportState): void {
  const event: FeasibilityTaskEvent = {
    field,
    task: { ...task, logs: [...task.logs] },
    state,
  };
  eventBus.emit(String(projectId), 'feasibility-report', event);
}

export interface ManagedTaskContext {
  readonly projectId: number;
  readonly field: FeasibilityTaskField;
  readonly taskId: string;
  /** 更新任务（可同时修改域状态）；若任务已取消会抛出 FeasibilityTaskCancelledError。 */
  update(partial: Partial<FeasibilityTaskState>, mutateState?: (state: FeasibilityReportState) => void): Promise<void>;
  /** 标记任务成功（默认 progress=100、status=success）。 */
  success(partial?: Partial<FeasibilityTaskState>, mutateState?: (state: FeasibilityReportState) => void): Promise<void>;
  /** 标记任务暂停（正文生成暂停用）。 */
  pause(partial?: Partial<FeasibilityTaskState>, mutateState?: (state: FeasibilityReportState) => void): Promise<void>;
  /** 标记任务失败（写 error 与日志）。 */
  fail(error: unknown): Promise<void>;
  isPauseRequested(): boolean;
  isCancelled(): boolean;
  assertAlive(): void;
  currentTask(): FeasibilityTaskState;
}

export interface StartManagedTaskOptions {
  initialLogs?: string[];
  initialProgress?: number;
  /** 任务启动时（校验通过后、置为 running 前）对状态做的预修改，例如清空旧下游/旧正文。 */
  initialState?: (state: FeasibilityReportState) => void;
  /** 启动前校验；抛错则不启动任务。 */
  validate?: (state: FeasibilityReportState) => void;
  /** 正文续写/补写允许在正文暂停时启动。 */
  allowPausedContent?: boolean;
}

export interface StartedManagedTask {
  task: FeasibilityTaskState;
  done: Promise<void>;
}

function makeTask(field: FeasibilityTaskField, type: FeasibilityTaskType, options: StartManagedTaskOptions): FeasibilityTaskState {
  const timestamp = new Date().toISOString();
  const task: FeasibilityTaskState = {
    task_id: `${type}-${crypto.randomUUID()}`,
    type,
    status: 'running',
    progress: Math.max(0, Math.min(100, Math.round(options.initialProgress || 0))),
    logs: [],
    started_at: timestamp,
    updated_at: timestamp,
    pause_requested: false,
  };
  for (const log of options.initialLogs || []) appendFeasibilityLog(task, log);
  return task;
}

/**
 * 启动一个可研后台任务：先同步占用项目任务槽，校验通过后落盘 running 状态并返回 {task, done}。
 * done 在任务结束（成功/失败/暂停）后 resolve；失败会写入任务 error，不向外 reject。
 */
export async function startManagedFeasibilityTask(
  projectId: number,
  field: FeasibilityTaskField,
  options: StartManagedTaskOptions,
  run: (ctx: ManagedTaskContext, previousState: FeasibilityReportState) => Promise<void>,
): Promise<StartedManagedTask> {
  const type = TASK_FIELD_TYPES[field];
  const active = getActiveFeasibilityTask(projectId);
  if (active) {
    throw new Error(`当前可研报告任务“${TASK_FIELD_LABELS[active.field]}”正在执行，请等待完成后再启动“${TASK_FIELD_LABELS[field]}”。`);
  }
  const task = makeTask(field, type, options);
  const entry: ActiveFeasibilityTask = { field, taskId: task.task_id, control: { cancelled: false, pauseRequested: false } };
  // 先占槽再校验：避免并发双击启动两个任务。
  setActiveFeasibilityTask(projectId, entry);

  let initialStateResult: FeasibilityReportState;
  let previousStateResult: FeasibilityReportState;
  try {
    initialStateResult = await updateFeasibilityState(projectId, (state) => {
      previousStateResult = JSON.parse(JSON.stringify(state)) as FeasibilityReportState;
      options.validate?.(state);
      if (state.contentTask?.status === 'paused' && field !== 'contentTask' && !options.allowPausedContent) {
        throw new Error('可研正文生成已暂停，请先继续当前正文生成或重置可研后再启动新的任务。');
      }
      if (field === 'contentTask' && state.contentTask?.status === 'paused' && !options.allowPausedContent) {
        throw new Error('可研正文生成已暂停，请先继续当前正文生成或重置可研后再启动新的任务。');
      }
      options.initialState?.(state);
      (state as unknown as Record<string, unknown>)[field] = { ...task, logs: [...task.logs] };
    });
  } catch (error) {
    removeActiveFeasibilityTask(projectId, task.task_id);
    throw error;
  }
  emitFeasibilityTaskEvent(projectId, field, task, initialStateResult);

  // 供 ctx 使用的最新任务副本；每次 update 都会整体写回 state[field]。
  let current: FeasibilityTaskState = { ...task, logs: [...task.logs] };
  let finished = false;

  const assertAlive = () => {
    if (entry.control.cancelled) throw new FeasibilityTaskCancelledError();
  };

  const persist = async (
    partial: Partial<FeasibilityTaskState> | undefined,
    mutateState: ((state: FeasibilityReportState) => void) | undefined,
    nextStatus?: FeasibilityTaskStatus,
  ): Promise<void> => {
    assertAlive();
    current = {
      ...current,
      ...(partial || {}),
      ...(nextStatus ? { status: nextStatus } : {}),
      updated_at: new Date().toISOString(),
    };
    current.logs = [...(current.logs || [])];
    if (current.logs.length > MAX_LOGS) current.logs = current.logs.slice(-MAX_LOGS);
    current.progress = Math.max(0, Math.min(100, Math.round(Number(current.progress) || 0)));
    const state = await updateFeasibilityState(projectId, (loaded) => {
      // 二次确认：任务在等待锁期间可能已被取消/重置。
      assertAlive();
      mutateState?.(loaded);
      (loaded as unknown as Record<string, unknown>)[field] = { ...current, logs: [...current.logs] };
    });
    emitFeasibilityTaskEvent(projectId, field, current, state);
  };

  const ctx: ManagedTaskContext = {
    projectId,
    field,
    taskId: task.task_id,
    async update(partial, mutateState) {
      await persist(partial, mutateState);
    },
    async success(partial = {}, mutateState) {
      if (finished) return;
      finished = true;
      const logs = partial.logs ?? current.logs;
      await persist({ ...partial, logs, error: undefined, progress: partial.progress ?? 100 }, mutateState, 'success');
    },
    async pause(partial = {}, mutateState) {
      if (finished) return;
      finished = true;
      const logs = partial.logs ?? current.logs;
      await persist({ ...partial, logs, pause_requested: false }, mutateState, 'paused');
    },
    async fail(error) {
      if (finished) return;
      finished = true;
      const message = errorMessage(error, '可研任务失败');
      const logs = [...current.logs];
      const nextTask = { ...current, logs };
      appendFeasibilityLog(nextTask, message);
      try {
        await persist({ logs: nextTask.logs, error: message, progress: Math.min(99, current.progress || 0) }, undefined, 'error');
      } catch {
        /* 任务状态写入失败不覆盖原始异常 */
      }
    },
    isPauseRequested: () => entry.control.pauseRequested,
    isCancelled: () => entry.control.cancelled,
    assertAlive,
    currentTask: () => current,
  };

  const done = (async () => {
    try {
      await run(ctx, previousStateResult!);
      if (!finished) {
        if (ctx.currentTask().status === 'paused') {
          finished = true;
        } else {
          await ctx.success();
        }
      }
    } catch (error) {
      if (!(error instanceof FeasibilityTaskCancelledError) && !entry.control.cancelled) {
        await ctx.fail(error);
      }
    } finally {
      removeActiveFeasibilityTask(projectId, task.task_id);
    }
  })();

  return { task: { ...task, logs: [...task.logs] }, done };
}

/** 请求暂停正在运行的正文生成：当前 AI 请求完成并落盘后任务进入 paused。 */
export async function requestPauseFeasibilityContent(projectId: number): Promise<FeasibilityReportState> {
  const active = getActiveFeasibilityTask(projectId);
  if (active && active.field === 'contentTask') {
    active.control.pauseRequested = true;
    const state = await updateFeasibilityState(projectId, (loaded) => {
      const currentTask = loaded.contentTask;
      if (!currentTask) return;
      currentTask.status = 'pausing';
      currentTask.pause_requested = true;
      currentTask.updated_at = new Date().toISOString();
      appendFeasibilityLog(currentTask, '已请求暂停，当前 AI 请求完成后停止调度新章节。');
    });
    if (state.contentTask) emitFeasibilityTaskEvent(projectId, 'contentTask', state.contentTask, state);
    return state;
  }
  const state = await loadFeasibilityState(projectId);
  if (state.contentTask && ['paused', 'pausing'].includes(state.contentTask.status)) return state;
  throw new Error('当前没有正在生成的可研正文任务。');
}

/**
 * 取消当前项目的可研任务并把任务标记为 error（用于资料/项目信息/分析/目录/关键参数保存与重置前）。
 * 旧任务在途的 AI 回调会因 control.cancelled 跳过写入；调用方随后可安全保存并清空下游。
 */
export async function cancelActiveFeasibilityTask(projectId: number, reason: string): Promise<boolean> {
  const active = getActiveFeasibilityTask(projectId);
  if (!active) return false;
  // 先设取消标记阻止在途回调写回；在移除登记前写入 error，避免重启归一化覆盖取消原因。
  active.control.cancelled = true;
  try {
    await updateFeasibilityState(projectId, (state) => {
      const task = (state as unknown as Record<string, unknown>)[active.field] as FeasibilityTaskState | undefined;
      if (!task || !['running', 'pausing'].includes(task.status)) return;
      task.status = 'error';
      task.error = reason;
      task.pause_requested = false;
      task.updated_at = new Date().toISOString();
      appendFeasibilityLog(task, reason);
    });
  } finally {
    removeActiveFeasibilityTask(projectId, active.taskId);
  }
  return true;
}

/** 读取当前任务（测试/诊断用）。 */
export async function loadFeasibilityTask(projectId: number, field: FeasibilityTaskField): Promise<FeasibilityTaskState | undefined> {
  const state = await loadFeasibilityState(projectId);
  return (state as unknown as Record<string, unknown>)[field] as FeasibilityTaskState | undefined;
}
