// 暗标检查进程内任务登记：用于区分“仍在运行”与“服务重启/异常留下的 running 状态”。
// 不依赖 store，避免 store 判定中断状态时产生循环引用。
export type BlindCheckTaskField = 'checkTask' | 'reviewTask' | 'fixTask' | 'extractionTask';

const activeTasks = new Set<string>();

function taskKey(projectId: number, field: BlindCheckTaskField): string {
  return `${projectId}:${field}`;
}

export function markBlindCheckTaskActive(projectId: number, field: BlindCheckTaskField): void {
  activeTasks.add(taskKey(projectId, field));
}

export function unmarkBlindCheckTaskActive(projectId: number, field: BlindCheckTaskField): void {
  activeTasks.delete(taskKey(projectId, field));
}

export function isBlindCheckTaskActive(projectId: number, field: BlindCheckTaskField): boolean {
  return activeTasks.has(taskKey(projectId, field));
}
