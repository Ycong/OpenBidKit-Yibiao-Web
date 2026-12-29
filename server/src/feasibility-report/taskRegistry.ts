// 可研任务进程内登记：用于区分“仍在运行”与“服务重启/异常遗留的 running 状态”。
// 独立模块避免 store 与 taskManager 循环引用。
import type { FeasibilityTaskField } from './types';

export interface FeasibilityTaskControl {
  cancelled: boolean;
  pauseRequested: boolean;
}

export interface ActiveFeasibilityTask {
  field: FeasibilityTaskField;
  taskId: string;
  control: FeasibilityTaskControl;
}

// 同一项目同一时刻只允许一个可研任务（对齐桌面 group-exclusive）。
const activeByProject = new Map<number, ActiveFeasibilityTask>();

export function getActiveFeasibilityTask(projectId: number): ActiveFeasibilityTask | undefined {
  return activeByProject.get(projectId);
}

export function setActiveFeasibilityTask(projectId: number, entry: ActiveFeasibilityTask): void {
  activeByProject.set(projectId, entry);
}

export function removeActiveFeasibilityTask(projectId: number, taskId: string): void {
  const current = activeByProject.get(projectId);
  if (current && current.taskId === taskId) activeByProject.delete(projectId);
}

export function isFeasibilityTaskActive(projectId: number, field: FeasibilityTaskField): boolean {
  const current = activeByProject.get(projectId);
  return Boolean(current && current.field === field);
}

/** 取消当前项目的可研任务：设置取消标记并立即移除登记，旧任务后续不得再写入状态。 */
export function cancelFeasibilityTasks(projectId: number): boolean {
  const current = activeByProject.get(projectId);
  if (!current) return false;
  current.control.cancelled = true;
  activeByProject.delete(projectId);
  return true;
}
