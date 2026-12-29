// Agent V2 检查点文件存储：按项目 + 任务类型隔离，写入采用临时文件 + rename。
// 不使用 Electron app 目录，默认落在 Web 数据目录 <dataDir>/agent-v2。

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getDataDir } from '../../document/paths';
import { markAgentV2Interrupted, normalizeAgentV2State } from './stateMachine';
import type { AgentV2State, AgentV2StateStore } from './types';

const STATE_FILE_VERSION = 1;

export function safeAgentV2Segment(value: unknown, label: string): string {
  const raw = String(value ?? '').trim();
  if (!raw) throw new Error(`Agent V2 ${label}不能为空`);
  const safe = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
  if (!safe) throw new Error(`Agent V2 ${label}无效`);
  return safe;
}

export function normalizeAgentV2ProjectId(value: unknown): number {
  const projectId = Number(value);
  if (!Number.isInteger(projectId) || projectId <= 0) throw new Error('Agent V2 项目标识无效');
  return projectId;
}

export function createAgentV2StateStore(options: { dataDir?: string; rootDir?: string } = {}): AgentV2StateStore {
  const rootDir = options.rootDir
    ? path.resolve(options.rootDir)
    : path.join(path.resolve(options.dataDir || getDataDir()), 'agent-v2');

  function projectDir(projectId: number): string {
    return path.join(rootDir, `project-${normalizeAgentV2ProjectId(projectId)}`);
  }

  function stateFile(projectId: number, taskType: string): string {
    return path.join(projectDir(projectId), `${safeAgentV2Segment(taskType, '任务类型')}.json`);
  }

  function readState(filePath: string): AgentV2State | null {
    if (!fs.existsSync(filePath)) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      throw new Error(`Agent V2 检查点文件损坏：${(error as Error)?.message || String(error)}`);
    }
    const state = normalizeAgentV2State(raw);
    if (!state) {
      throw new Error('Agent V2 检查点文件缺少必要字段，无法恢复');
    }
    // 进程重启后磁盘残留 running：读取即视为中断，保留阶段/日志/轮次供续跑。
    return state.status === 'running' ? markAgentV2Interrupted(state) : state;
  }

  return {
    load(projectId: number, taskType: string): AgentV2State | null {
      const state = readState(stateFile(projectId, taskType));
      if (!state) return null;
      // 防止跨项目或同目录改名后的脏检查点被误用。
      if (state.project_id !== normalizeAgentV2ProjectId(projectId) || state.task_type !== taskType) return null;
      return state;
    },
    save(state: AgentV2State): void {
      const projectId = normalizeAgentV2ProjectId(state.project_id);
      const filePath = stateFile(projectId, state.task_type);
      const dir = path.dirname(filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tempPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
      const payload = JSON.stringify({ ...state, version: STATE_FILE_VERSION }, null, 2);
      fs.writeFileSync(tempPath, payload, 'utf8');
      fs.renameSync(tempPath, filePath);
    },
    remove(projectId: number, taskType: string): void {
      fs.rmSync(stateFile(projectId, taskType), { force: true });
    },
  };
}

/** 列出某项目全部 Agent V2 检查点（读取时将残留 running 规范化为 interrupted）。 */
export function listAgentV2States(projectId: number, options: { dataDir?: string; rootDir?: string } = {}): AgentV2State[] {
  const store = createAgentV2StateStore(options);
  const rootDir = options.rootDir
    ? path.resolve(options.rootDir)
    : path.join(path.resolve(options.dataDir || getDataDir()), 'agent-v2');
  const dir = path.join(rootDir, `project-${normalizeAgentV2ProjectId(projectId)}`);
  if (!fs.existsSync(dir)) return [];
  const states: AgentV2State[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Record<string, unknown>;
    const state = normalizeAgentV2State(raw);
    if (!state) continue;
    const loaded = store.load(state.project_id, state.task_type);
    if (loaded) states.push(loaded);
  }
  return states;
}
