import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { eventBus, type SseChannel } from '../events/bus';
import { loadState, saveBlindCheckTask } from './store';
import { cancelBlindCheckTask, isBlindCheckTaskCancelled, runBlindCheckTask, type BlindCheckTaskEvent } from './taskProgress';
import type { BlindCheckTaskState } from './types';

let dataDir = '';
let oldDataDir: string | undefined;

before(async () => {
  oldDataDir = process.env.YIBIAO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-task-progress-test-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
});

after(async () => {
  if (oldDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = oldDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('taskProgress: 任务进度与日志持久化并通过 SSE 广播', async () => {
  const events: BlindCheckTaskEvent[] = [];
  const unsubscribe = eventBus.subscribe('1', (event) => {
    if ((event.channel as SseChannel) === 'blind-check') events.push(event.data as BlindCheckTaskEvent);
  });
  const observed: { state?: Awaited<ReturnType<typeof loadState>> } = {};
  try {
    const result = await runBlindCheckTask(1, 'checkTask', '开始检查。', async (task) => {
      await task.update(40, '阶段一完成。');
      task.log('Agent 正在读取正文。');
      await task.update(70, '阶段二完成。');
      observed.state = await loadState(1);
      await task.success('检查完成。');
      return 'ok';
    });
    assert.equal(result, 'ok');
    assert.equal(observed.state?.checkTask?.status, 'running');
    assert.equal(observed.state?.checkTask?.progress, 70);
    assert.deepEqual(observed.state?.checkTask?.logs, ['开始检查。', '阶段一完成。', 'Agent 正在读取正文。', '阶段二完成。']);
    const final = await loadState(1);
    assert.equal(final.checkTask?.status, 'success');
    assert.equal(final.checkTask?.progress, 100);
    assert.equal(final.checkTask?.logs.at(-1), '检查完成。');
    assert.ok(events.length >= 4);
    assert.equal(events[0]?.field, 'checkTask');
    assert.equal(events[0]?.task.status, 'running');
    assert.equal(events.at(-1)?.task.status, 'success');
    assert.equal(events.at(-1)?.task.logs.at(-1), '检查完成。');
  } finally {
    unsubscribe();
  }
});

test('taskProgress: 异常写入 error 状态并继续抛出', async () => {
  await assert.rejects(
    runBlindCheckTask(1, 'reviewTask', '开始复核。', async (task) => {
      await task.update(20, '正在准备材料。');
      throw new Error('模型不可用');
    }),
    /模型不可用/,
  );
  const state = await loadState(1);
  assert.equal(state.reviewTask?.status, 'error');
  assert.equal(state.reviewTask?.error, '模型不可用');
  assert.match(state.reviewTask?.logs.join('\n') || '', /开始复核/);
});

test('taskProgress: 同类任务并发启动被阻止', async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = runBlindCheckTask(1, 'fixTask', '开始修复。', async (task) => {
    await gate;
    await task.success('修复完成。');
    return 'first';
  });
  await assert.rejects(
    runBlindCheckTask(1, 'fixTask', '并发修复。', async () => 'second'),
    /正在运行/,
  );
  release?.();
  assert.equal(await first, 'first');
});

test('taskProgress: 非活跃的遗留 running 状态读取时标记为中断', async () => {
  await saveBlindCheckTask(1, 'extractionTask', {
    task_id: 'extract-old',
    type: 'blind-check-extraction',
    status: 'running',
    progress: 30,
    logs: ['开始提取。'],
    started_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:01.000Z',
  });
  const state = await loadState(1);
  assert.equal(state.extractionTask?.status, 'error');
  assert.match(state.extractionTask?.error || '', /中断/);
});

test('taskProgress: onStart 同步回调初始任务态，取消立即中止并释放同类任务占用', async () => {
  let startedTask: BlindCheckTaskState | undefined;
  let aborted = false;
  const running = runBlindCheckTask(1, 'reviewTask', '开始复核。', async (task) => {
    await new Promise<void>((resolve) => {
      const releaseGate = () => {
        aborted = true;
        resolve();
      };
      if (task.signal.aborted) releaseGate();
      else task.signal.addEventListener('abort', releaseGate, { once: true });
    });
    if (task.signal.aborted) throw new Error('已取消');
    await task.success('复核完成。');
    return 'ok';
  }, {
    onStart: (task) => {
      startedTask = task;
    },
  });

  // onStart 在首个 await 前同步回调，路由可立即返回初始任务态。
  assert.equal(startedTask?.status, 'running');
  assert.equal(startedTask?.progress, 0);
  assert.equal(startedTask?.type, 'blind-check-review');
  assert.match(startedTask?.logs.join('\n') || '', /开始复核/);

  // 没有运行中的任务时，取消指定字段返回空数组。
  assert.deepEqual(cancelBlindCheckTask(1, 'fixTask'), []);
  assert.deepEqual(cancelBlindCheckTask(1, 'reviewTask'), ['reviewTask']);
  assert.equal(isBlindCheckTaskCancelled(1, 'reviewTask'), true);
  await assert.rejects(running, /任务已取消/);
  assert.equal(aborted, true);

  const final = await loadState(1);
  assert.equal(final.reviewTask?.status, 'error');
  assert.equal(final.reviewTask?.error, '任务已取消');
  assert.match(final.reviewTask?.logs.join('\n') || '', /任务已取消/);

  // 取消后任务登记已释放，可以重新启动同类任务。
  const next = await runBlindCheckTask(1, 'reviewTask', '重新复核。', async (task) => {
    await task.success('复核完成。');
    return 'ok';
  });
  assert.equal(next, 'ok');
});
