// P1-3 暗标接口异步化与取消：路由立即返回 202 + 初始任务态，后台执行并经 SSE 播报；
// 取消接口中止任务并写回 error 状态，取消信号透传到 OpenXmlHelper 与 Agent。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import Fastify from 'fastify';
import { blindCheckRoutes } from './blind-check';
import { eventBus, type SseChannel } from '../events/bus';
import { importFile, loadState, resolveWorkspacePath } from '../blind-check/store';
import { runBlindCheckInspection } from '../blind-check/service';
import { isBlindCheckTaskActive } from '../blind-check/taskRegistry';
import { setOpenXmlHelperServiceForTest, type OpenXmlHelperService } from '../openxml/service';
import type { BlindCheckTaskEvent } from '../blind-check/taskProgress';
import type { BlindCheckTaskState } from '../blind-check/types';
import type { AgentRunTaskPayload, AgentService } from '../agent/types';

let dataDir = '';
let oldDataDir: string | undefined;

before(async () => {
  oldDataDir = process.env.YIBIAO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-blind-check-async-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
});

after(async () => {
  if (oldDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = oldDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
});

const fakeInspectReport = {
  summary: { high: 0, medium: 0, low: 0, total: 0 },
  stats: {
    paragraphs: 1,
    body_paragraphs: 1,
    table_paragraphs: 0,
    tables: 0,
    sections: 1,
    toc_entries: 0,
    headings: 0,
    heading_sources: {},
    cover_paragraphs: 0,
    images: 0,
    image_formats: {},
    vector_images: 0,
    rules_checked: 1,
    duration_ms: 1,
  },
  rule_errors: [],
  groups: [],
};

type FakeOpenXml = Pick<
  OpenXmlHelperService,
  'isAvailable' | 'executablePath' | 'blindCheckInspect' | 'blindCheckFix' | 'blindCheckDump' | 'blindCheckEdit'
>;

function baseOpenXml(overrides: Partial<FakeOpenXml> = {}): FakeOpenXml {
  return {
    isAvailable: () => true,
    executablePath: '/fake/openxmlhelper',
    blindCheckInspect: async () => ({ report: fakeInspectReport, result: { ok: true } as never }),
    blindCheckDump: async () => ({ report: { text: '[p1] 测试正文', images: [] }, result: { ok: true } as never }),
    blindCheckFix: async () => ({ report: {}, result: { ok: true } as never }),
    blindCheckEdit: async () => ({ report: {}, result: { ok: true } as never }),
    ...overrides,
  };
}

function installOpenXml(fake: FakeOpenXml): void {
  setOpenXmlHelperServiceForTest(fake as unknown as OpenXmlHelperService);
}

async function buildApp(
  projectId: number,
  decorations: { prisma?: unknown; agentService?: unknown } = {},
): Promise<ReturnType<typeof Fastify>> {
  const app = Fastify();
  if (decorations.prisma) (app as unknown as { prisma: unknown }).prisma = decorations.prisma;
  if (decorations.agentService) (app as unknown as { agentService: unknown }).agentService = decorations.agentService;
  app.addHook('preHandler', async (req) => {
    (req as unknown as { projectId: number }).projectId = projectId;
  });
  await app.register(blindCheckRoutes);
  await app.ready();
  return app;
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - start > timeoutMs) throw new Error('等待暗标异步任务状态超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function abortableWait(signal: AbortSignal | undefined): Promise<never> {
  return new Promise<never>((_, reject) => {
    const abort = () => reject(new Error('aborted'));
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

test('POST /blind-check/run-check：立即返回 202，SSE 播报，取消中止并释放并发占用', async () => {
  await importFile(1, 'async-check.docx', Buffer.from('PK\u0003\u0004async-check'));
  const events: BlindCheckTaskEvent[] = [];
  const unsubscribe = eventBus.subscribe('1', (event) => {
    if ((event.channel as SseChannel) === 'blind-check') events.push(event.data as BlindCheckTaskEvent);
  });

  let inspectCount = 0;
  let signalSeen: AbortSignal | undefined;
  let inspectStartedResolve!: () => void;
  const inspectStarted = new Promise<void>((resolve) => {
    inspectStartedResolve = resolve;
  });
  installOpenXml(baseOpenXml({
    blindCheckInspect: async (_workspaceDir, _request, options) => {
      inspectCount += 1;
      if (inspectCount === 1) {
        signalSeen = options?.signal;
        inspectStartedResolve();
        await abortableWait(options?.signal);
      }
      return { report: fakeInspectReport, result: { ok: true } as never };
    },
  }));
  const app = await buildApp(1);
  try {
    const startAt = Date.now();
    let response = await app.inject({ method: 'POST', url: '/blind-check/run-check' });
    const elapsed = Date.now() - startAt;
    assert.equal(response.statusCode, 202);
    assert.ok(elapsed < 500, `run-check 异步返回耗时 ${elapsed}ms，应小于 500ms`);
    const payload = response.json() as { ok: boolean; task: BlindCheckTaskState };
    assert.equal(payload.ok, true);
    assert.equal(payload.task.status, 'running');
    assert.equal(payload.task.progress, 0);
    assert.equal(payload.task.type, 'blind-check-check');
    assert.match(payload.task.task_id, /^checkTask-/);
    assert.match(payload.task.logs.join('\n'), /开始程序检查/);

    await inspectStarted;
    await waitFor(async () => {
      const state = await loadState(1);
      return state.checkTask?.status === 'running'
        && events.some((event) => event.field === 'checkTask' && event.task.status === 'running');
    });

    // 同类任务运行中再次触发返回 409，不产生第二个任务。
    const conflict = await app.inject({ method: 'POST', url: '/blind-check/run-check' });
    assert.equal(conflict.statusCode, 409);
    assert.match((conflict.json() as { error: string }).error, /正在运行/);

    const invalidCancel = await app.inject({ method: 'POST', url: '/blind-check/cancel', payload: { field: 'unknown' } });
    assert.equal(invalidCancel.statusCode, 400);

    // 取消支持短名（check → checkTask）。
    response = await app.inject({ method: 'POST', url: '/blind-check/cancel', payload: { field: 'check' } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual((response.json() as { cancelled: string[] }).cancelled, ['checkTask']);

    await waitFor(async () => {
      const state = await loadState(1);
      return state.checkTask?.status === 'error' && state.checkTask?.error === '任务已取消';
    });
    assert.equal(signalSeen?.aborted, true);
    await waitFor(async () => !isBlindCheckTaskActive(1, 'checkTask'));
    assert.match((await loadState(1)).checkTask?.logs.join('\n') || '', /任务已取消/);

    // 取消后可重新启动并正常完成。
    response = await app.inject({ method: 'POST', url: '/blind-check/run-check' });
    assert.equal(response.statusCode, 202);
    await waitFor(async () => {
      const state = await loadState(1);
      return state.checkTask?.status === 'success' && state.result.status === 'success';
    });
    assert.equal(inspectCount, 2);
  } finally {
    unsubscribe();
    installOpenXml(baseOpenXml());
    setOpenXmlHelperServiceForTest(null);
    await app.close();
  }
});

test('POST /blind-check/run-review：后台执行并把取消信号透传给 Agent', async () => {
  await importFile(2, 'async-review.docx', Buffer.from('PK\u0003\u0004async-review'));
  await runBlindCheckInspection(2, { openXml: baseOpenXml() });

  let agentStartedResolve!: () => void;
  const agentStarted = new Promise<void>((resolve) => {
    agentStartedResolve = resolve;
  });
  let agentSignal: AbortSignal | undefined;
  let runPayload: AgentRunTaskPayload | undefined;
  const agentService = {
    runTask: async (payload: AgentRunTaskPayload) => {
      runPayload = payload;
      agentSignal = payload.signal;
      agentStartedResolve();
      await abortableWait(payload.signal);
      return {};
    },
  } as unknown as AgentService;
  installOpenXml(baseOpenXml());
  const app = await buildApp(2, { agentService });
  try {
    const startAt = Date.now();
    const response = await app.inject({ method: 'POST', url: '/blind-check/run-review' });
    const elapsed = Date.now() - startAt;
    assert.equal(response.statusCode, 202);
    assert.ok(elapsed < 500, `run-review 异步返回耗时 ${elapsed}ms，应小于 500ms`);
    const payload = response.json() as { ok: boolean; task: BlindCheckTaskState };
    assert.equal(payload.ok, true);
    assert.equal(payload.task.status, 'running');
    assert.equal(payload.task.type, 'blind-check-review');
    assert.match(payload.task.task_id, /^reviewTask-/);

    await agentStarted;
    assert.equal(runPayload?.title, '暗标合规 AI 复核');
    assert.ok(agentSignal);
    assert.equal(agentSignal?.aborted, false);

    const cancel = await app.inject({ method: 'POST', url: '/blind-check/cancel', payload: { type: 'reviewTask' } });
    assert.equal(cancel.statusCode, 200);
    assert.deepEqual((cancel.json() as { cancelled: string[] }).cancelled, ['reviewTask']);

    await waitFor(async () => {
      const state = await loadState(2);
      return state.reviewTask?.status === 'error' && state.reviewTask?.error === '任务已取消';
    });
    assert.equal(agentSignal?.aborted, true);
    assert.equal((await loadState(2)).review?.status, 'error');
  } finally {
    setOpenXmlHelperServiceForTest(null);
    await app.close();
  }
});

test('POST /blind-check/run-fix：立即返回 202，取消透传到 OpenXmlHelper 修复调用', async () => {
  await importFile(3, 'async-fix.docx', Buffer.from('PK\u0003\u0004async-fix'));
  await runBlindCheckInspection(3, { openXml: baseOpenXml() });

  let fixStartedResolve!: () => void;
  const fixStarted = new Promise<void>((resolve) => {
    fixStartedResolve = resolve;
  });
  let fixSignal: AbortSignal | undefined;
  installOpenXml(baseOpenXml({
    blindCheckFix: async (_workspaceDir, _request, options) => {
      fixSignal = options?.signal;
      fixStartedResolve();
      await abortableWait(options?.signal);
      return { report: {}, result: { ok: true } as never };
    },
  }));
  const app = await buildApp(3);
  try {
    const startAt = Date.now();
    const response = await app.inject({
      method: 'POST',
      url: '/blind-check/run-fix',
      payload: { fixRules: ['page.margins'] },
    });
    const elapsed = Date.now() - startAt;
    assert.equal(response.statusCode, 202);
    assert.ok(elapsed < 500, `run-fix 异步返回耗时 ${elapsed}ms，应小于 500ms`);
    const payload = response.json() as { ok: boolean; task: BlindCheckTaskState };
    assert.equal(payload.ok, true);
    assert.equal(payload.task.type, 'blind-check-fix');
    assert.match(payload.task.task_id, /^fixTask-/);

    await fixStarted;
    assert.equal(fixSignal?.aborted, false);
    const cancel = await app.inject({ method: 'POST', url: '/blind-check/cancel', payload: { field: 'fixTask' } });
    assert.equal(cancel.statusCode, 200);
    assert.deepEqual((cancel.json() as { cancelled: string[] }).cancelled, ['fixTask']);

    await waitFor(async () => {
      const state = await loadState(3);
      return state.fixTask?.status === 'error' && state.fixTask?.error === '任务已取消';
    });
    assert.equal(fixSignal?.aborted, true);
    const state = await loadState(3);
    assert.equal(state.fixResult.status, 'error');
    assert.equal(state.fixResult.inputSignature, state.currentSignature);
  } finally {
    setOpenXmlHelperServiceForTest(null);
    await app.close();
  }
});

const TENDER = [
  '技术标正文采用宋体四号字，行距固定值25磅，首行缩进2字符。',
  '技术标页边距上下左右均为2.5厘米。',
  '技术标页眉不得有内容，页脚只准出现页码。',
  '技术标正文不得使用加粗、彩色文字。',
  '技术标正文两端对齐。',
].join('\n');

const AI_OUTPUT = {
  fields: {
    'body.font_cn': { value: '宋体', evidence: '技术标正文采用宋体四号字' },
    'body.size_pt': { value: '四号', evidence: '技术标正文采用宋体四号字' },
    'body.line_pt': { value: '25磅', evidence: '行距固定值25磅' },
    'body.first_line_indent_chars': { value: '2字符', evidence: '首行缩进2字符' },
    'page.margin_top_cm': { value: '2.5厘米', evidence: '技术标页边距上下左右均为2.5厘米' },
    'structure.forbid_header_content': { value: '不得有内容', evidence: '技术标页眉不得有内容' },
    'structure.page_number': { value: '页脚只准出现页码', evidence: '页脚只准出现页码' },
    'body.allow_bold': { value: 'false', evidence: '技术标正文不得使用加粗、彩色文字' },
    'body.allow_color': { value: 'false', evidence: '技术标正文不得使用加粗、彩色文字' },
    'body.alignment': { value: '两端对齐', evidence: '技术标正文两端对齐' },
  },
  manual: ['标题居中'],
  notes: '备注',
};

test('POST /blind-check/extract-preset：立即返回 202，AI 提取在后台完成并保存预设', async () => {
  await importFile(4, 'async-extract.docx', Buffer.from('PK\u0003\u0004async-extract'));
  const tenderFile = resolveWorkspacePath(4, 'technical-plan/tender.md');
  await fs.mkdir(path.dirname(tenderFile), { recursive: true });
  await fs.writeFile(tenderFile, TENDER, 'utf8');

  let releaseResponse!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  let requestSeenResolve!: () => void;
  const requestSeen = new Promise<void>((resolve) => {
    requestSeenResolve = resolve;
  });
  const aiServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      requestSeenResolve();
      void gate.then(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify(AI_OUTPUT) } }],
          usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
        }));
      });
    });
  });
  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (aiServer.address() as AddressInfo).port;
  const prisma = {
    project: {
      findUnique: async ({ where }: { where: { id: number } }) => ({
        id: where.id,
        ownerId: 1,
        name: '测试项目',
        bidderName: '',
      }),
    },
    appConfig: {
      upsert: async () => ({
        data: {
          text_model_provider: 'custom',
          base_url: `http://127.0.0.1:${port}/v1`,
          model_name: 'test-model',
          api_key: 'test-key',
          request_mode: 'normal',
          multimodal_enabled: false,
        },
      }),
    },
    userConfig: {
      upsert: async () => ({ data: {} }),
    },
  };
  const app = await buildApp(4, { prisma });
  let released = false;
  try {
    const startAt = Date.now();
    const response = await app.inject({ method: 'POST', url: '/blind-check/extract-preset' });
    const elapsed = Date.now() - startAt;
    assert.equal(response.statusCode, 202);
    assert.ok(elapsed < 500, `extract-preset 异步返回耗时 ${elapsed}ms，应小于 500ms`);
    const payload = response.json() as { ok: boolean; task: BlindCheckTaskState };
    assert.equal(payload.ok, true);
    assert.equal(payload.task.status, 'running');
    assert.equal(payload.task.type, 'blind-check-extraction');
    assert.match(payload.task.task_id, /^extractionTask-/);

    await requestSeen;
    const running = await loadState(4);
    assert.equal(running.extractionTask?.status, 'running');
    assert.equal(running.extractionTask?.stats, undefined);

    releaseResponse();
    released = true;
    await waitFor(async () => {
      const state = await loadState(4);
      return state.extractionTask?.status === 'success';
    });
    const final = await loadState(4);
    assert.ok(final.extractionTask?.stats?.presetId);
    assert.ok(final.presetId);
    assert.equal(final.extractionTask?.stats?.presetName, '技术方案招标文件（AI 提取）');
    assert.match(final.extractionTask?.logs.join('\n') || '', /格式要求提取完成/);
  } finally {
    if (!released) releaseResponse();
    (aiServer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => aiServer.close(() => resolve()));
    await app.close();
  }
});
