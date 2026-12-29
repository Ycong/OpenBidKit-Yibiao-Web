import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgentV2StateStore } from '../../agent/v2/stateStore';
import type { AgentV2State } from '../../agent/v2/types';
import { extractOriginalOutlineWithAgent } from './outlineGenerationHelpers';

function agentSuccess(content: string): unknown {
  return {
    success: true,
    task_id: 'outline-agent-task',
    title: '原方案旧目录智能提取',
    workspace_dir: '/tmp/outline-agent',
    output_file: 'original-outline.json',
    output_content: content,
    assistant_text: '',
    diff: [],
    session_id: 'outline-session',
    retry_count: 0,
    retry_attempts: [],
  };
}

test('目录 Agent V2：原方案旧目录抽取校验失败后修复，阶段与检查点落盘', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'outline-agent-v2-'));
  const previous = process.env.YIBIAO_DATA_DIR;
  process.env.YIBIAO_DATA_DIR = dir;
  try {
    const calls: Array<{ prompt: string; persistent?: Record<string, unknown>; files?: unknown[] }> = [];
    const validOutline = JSON.stringify({
      outline: [
        { id: '1', title: '项目概述', description: '概述项目背景' },
        { id: '2', title: '技术方案', description: '技术方案总体安排' },
      ],
    });
    const agentService = {
      runTask: async (payload: Record<string, any>) => {
        calls.push({ prompt: String(payload.prompt || ''), persistent: payload.persistent_task, files: payload.files });
        // 第 1 次旧目录抽取返回空目录，触发 V2 校验失败与修复；第 2 次为 V2 修复；第 3 次为旧目录补漏（legacy complete）。
        if (calls.length === 1) return agentSuccess(JSON.stringify({ outline: [] }));
        return agentSuccess(validOutline);
      },
    };
    const store = createAgentV2StateStore({ dataDir: dir });
    const states: AgentV2State[] = [];
    const logs: string[] = [];
    const outline = await extractOriginalOutlineWithAgent(
      agentService as never,
      undefined,
      { outlineMode: 'aligned' },
      '# 原方案\n\n第一章 项目概述\n第二章 技术方案',
      (message) => { logs.push(String(message)); },
      {
        projectId: 33,
        taskId: 'outline-task-1',
        taskType: 'outline-generation:original-extraction',
        persistentTaskKey: 'test-outline-original-extraction',
        store,
        onState: (state) => { states.push(state); },
      },
    );

    assert.equal(outline.outline?.length, 2);
    assert.equal(calls.length, 3);
    assert.equal(calls[0]?.persistent?.task_key, 'test-outline-original-extraction-p33');
    assert.equal(calls[0]?.persistent?.mode, 'create');
    assert.equal(calls[1]?.persistent?.mode, 'resume');
    assert.match(calls[1]?.prompt || '', /目录输出校验失败/);
    assert.match(calls[1]?.prompt || '', /一级目录不能为空/);
    assert.ok((calls[0]?.files || []).some((file: any) => file.path === 'original-plan.md'));

    const taskStates = states.filter((state) => state.status === 'completed');
    assert.ok(snapshotsIncludeStage(states, 'validate', 'error'));
    assert.ok(snapshotsIncludeStage(states, 'repair', 'success'));
    assert.ok(taskStates.some((state) => state.status === 'completed'));
    assert.ok(logs.some((line) => line.includes('Agent 旧目录提取通过程序校验')));

    const saved = store.load(33, 'outline-generation:original-extraction');
    assert.equal(saved?.status, 'completed');
    assert.equal(saved?.repair_rounds, 1);
    assert.equal(saved?.stages.at(-1)?.kind, 'complete');
  } finally {
    if (previous === undefined) delete process.env.YIBIAO_DATA_DIR;
    else process.env.YIBIAO_DATA_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function snapshotsIncludeStage(states: AgentV2State[], kind: string, status: string): boolean {
  return states.some((state) => state.stages.some((stage) => stage.kind === kind && stage.status === status));
}
