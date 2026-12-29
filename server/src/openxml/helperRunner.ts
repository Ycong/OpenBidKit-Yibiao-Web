// OpenXmlHelper 助手进程与任务队列（移植自桌面 client/electron/services/openXmlHelperService.cjs 的 createHelperRunner）。
//
// 协议：
//  - 启动：<openxmlhelper> --workspace <workspaceDir>（常驻，stdio JSON 行）；
//  - 任务：在 <workspaceDir>/openxml-jobs/<jobId>/request.json 写入 { ...request, action }，
//    向 stdin 写 {"v":1,"type":"run","job":"<jobId>"}\n；助手执行完在 stdout 输出
//    {"v":1,"type":"done","job":"<jobId>","ok":true} 并把结果写入同目录 result.json；
//  - 一次只跑一个任务：内部串行队列；超时/取消会终止整个助手进程，下一次任务重新拉起。
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const OPENXML_ENVIRONMENT_ERROR_CODE = 'OPENXML_ENVIRONMENT';
export const OPENXML_HELPER_SIGNAL_VERSION = 1;
const JOB_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const DEFAULT_JOB_TIMEOUT_MS = 15000;

export type OpenXmlLogFn = (event: string, payload?: Record<string, unknown>) => void;

export interface HelperRunnerOptions {
  workspaceDir: string;
  executablePath: string;
  name?: string;
  writeLog?: OpenXmlLogFn;
  env?: NodeJS.ProcessEnv;
}

export interface RunJobOptions {
  action: string;
  request?: Record<string, unknown>;
  prepare?: (jobDir: string) => void | Promise<void>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RunJobResult {
  ok: boolean;
  jobDir: string;
  action?: string;
  error?: string | null;
  errorKind?: string;
  output?: string | null;
  blockCount?: number | null;
  [key: string]: unknown;
}

export interface HelperRunner {
  runJob(options: RunJobOptions): Promise<RunJobResult>;
  close(): Promise<void>;
  isRunning(): boolean;
  readonly workspaceDir: string;
  readonly jobsDir: string;
  readonly executablePath: string;
}

export function createJobId(): string {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

function getAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error('Open XML 任务已取消') as Error & { code?: string };
  error.code = 'TASK_CANCELLED';
  return error;
}

function compactError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createHelperRunner(options: HelperRunnerOptions): HelperRunner {
  const workspaceDir = path.resolve(options.workspaceDir);
  const jobsDir = path.join(workspaceDir, 'openxml-jobs');
  const executablePath = options.executablePath;
  const name = options.name || 'main';
  const writeLog: OpenXmlLogFn = options.writeLog || (() => undefined);

  let child: ChildProcessWithoutNullStreams | null = null;
  let stdoutBuffer = '';
  let queue: Promise<unknown> = Promise.resolve();
  let terminationPromise: Promise<void> | null = null;
  const pending = new Map<string, { resolve: (value: { ok: boolean }) => void; reject: (error: Error) => void; cleanup?: () => void }>();

  function log(event: string, payload: Record<string, unknown> = {}): void {
    try {
      writeLog(event, { helper: name, ...payload });
    } catch {
      // 日志失败不影响任务
    }
  }

  function rejectPending(error: Error): void {
    for (const [jobId, waiter] of pending.entries()) {
      waiter.cleanup?.();
      waiter.reject(error);
      pending.delete(jobId);
    }
  }

  function handleSignalLine(line: string): void {
    let signal: Record<string, unknown>;
    try {
      signal = JSON.parse(line) as Record<string, unknown>;
    } catch (error) {
      log('openxml.signal.parse_error', { line, error: compactError(error) });
      return;
    }
    if (signal?.v !== OPENXML_HELPER_SIGNAL_VERSION || signal?.type !== 'done') {
      log('openxml.signal.ignored', { line });
      return;
    }
    const jobId = String(signal.job || '').trim();
    const waiter = pending.get(jobId);
    if (!waiter) {
      log('openxml.signal.unmatched', { job: jobId });
      return;
    }
    waiter.cleanup?.();
    pending.delete(jobId);
    waiter.resolve({ ok: signal.ok === true });
  }

  function handleStdoutChunk(chunk: string | Buffer): void {
    stdoutBuffer += String(chunk || '');
    let newline = stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline).replace(/\r$/, '');
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line.trim()) handleSignalLine(line);
      newline = stdoutBuffer.indexOf('\n');
    }
  }

  function spawnHelper(): void {
    fs.mkdirSync(jobsDir, { recursive: true });
    if (!fs.existsSync(executablePath)) {
      throw new Error(`找不到 Open XML 助手：${executablePath}`);
    }
    const next = spawn(executablePath, ['--workspace', workspaceDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      env: { ...process.env, ...options.env, DOTNET_NOLOGO: '1' },
    });

    let recentStderr = '';
    let exitedUnexpectedly = false;
    next.stdout.setEncoding('utf8');
    next.stderr.setEncoding('utf8');
    next.stdout.on('data', handleStdoutChunk);
    next.stderr.on('data', (chunk: string | Buffer) => {
      const text = String(chunk || '').trim();
      if (text) recentStderr = `${recentStderr}\n${text}`.trim().slice(-500);
      log('openxml.helper.stderr', { message: text });
    });
    next.on('error', (error) => {
      log('openxml.helper.spawn_error', { error: compactError(error) });
      if (child === next) {
        child = null;
        stdoutBuffer = '';
        rejectPending(error);
      }
    });
    next.on('exit', (code, signal) => {
      log('openxml.helper.exit', { code, signal });
      if (child === next) {
        child = null;
        stdoutBuffer = '';
        exitedUnexpectedly = true;
      }
    });
    next.on('close', () => {
      if (!exitedUnexpectedly) return;
      exitedUnexpectedly = false;
      const detail = recentStderr.replace(/\s+/g, ' ').trim();
      rejectPending(new Error(detail ? `Open XML 助手已退出：${detail}` : 'Open XML 助手已退出'));
    });
    child = next;
    log('openxml.helper.started', { command: executablePath });
  }

  async function terminateHelper(): Promise<void> {
    if (terminationPromise) return terminationPromise;
    const current = child;
    child = null;
    stdoutBuffer = '';
    if (!current) return;

    terminationPromise = new Promise<void>((resolve) => {
      let settled = false;
      const timers: NodeJS.Timeout[] = [];
      const finish = () => {
        if (settled) return;
        settled = true;
        for (const timer of timers) clearTimeout(timer);
        resolve();
      };
      if (current.exitCode !== null || current.signalCode !== null) {
        finish();
        return;
      }
      current.once('exit', finish);
      current.once('error', finish);
      // 2 秒未退出补发强杀，但继续等真实退出，避免残留句柄。
      timers.push(setTimeout(() => {
        try { current.kill('SIGKILL'); } catch { /* ignore */ }
      }, 2000));
      timers.push(setTimeout(finish, 15000));
      try { current.stdin?.end(); } catch { /* ignore */ }
      try {
        current.kill();
      } catch {
        finish();
      }
    });
    try {
      await terminationPromise;
    } finally {
      terminationPromise = null;
    }
  }

  function sendRun(jobId: string): void {
    if (!child?.stdin || child.stdin.destroyed) {
      throw new Error('Open XML 助手尚未就绪');
    }
    child.stdin.write(`${JSON.stringify({ v: OPENXML_HELPER_SIGNAL_VERSION, type: 'run', job: jobId })}\n`, 'utf8');
  }

  function readResult(jobDir: string): RunJobResult {
    const raw = fs.readFileSync(path.join(jobDir, 'result.json'), 'utf8');
    return JSON.parse(raw) as RunJobResult;
  }

  function enqueue<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let started = false;
    const execute = async (): Promise<T> => {
      started = true;
      if (signal?.aborted) throw getAbortError(signal);
      return work();
    };
    const run = queue.then(execute, execute);
    queue = run.then(() => undefined, () => undefined);
    if (!signal) return run;

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = () => signal.removeEventListener('abort', onAbort);
      const settle = (handler: (value: never) => void, value: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        handler(value as never);
      };
      const onAbort = () => {
        if (!started) settle(reject as (value: never) => void, getAbortError(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      run.then(
        (value) => settle(resolve as (value: never) => void, value),
        (error) => settle(reject as (value: never) => void, error),
      );
    });
  }

  async function runJob(runOptions: RunJobOptions): Promise<RunJobResult> {
    const jobAction = String(runOptions.action || '').trim();
    if (!jobAction) throw new Error('缺少 action');
    if (runOptions.signal?.aborted) throw getAbortError(runOptions.signal);

    return enqueue(async () => {
      const jobId = createJobId();
      if (!JOB_ID_PATTERN.test(jobId)) throw new Error(`任务编号不合法：${jobId}`);
      const jobDir = path.join(jobsDir, jobId);
      try {
        fs.mkdirSync(jobDir, { recursive: true });
        fs.writeFileSync(
          path.join(jobDir, 'request.json'),
          `${JSON.stringify({ ...(runOptions.request || {}), action: jobAction }, null, 2)}\n`,
          'utf8',
        );
        if (typeof runOptions.prepare === 'function') await runOptions.prepare(jobDir);
        if (runOptions.signal?.aborted) throw getAbortError(runOptions.signal);

        if (!child || child.killed) spawnHelper();
        if (runOptions.signal?.aborted) {
          await terminateHelper();
          throw getAbortError(runOptions.signal);
        }

        const timeoutMs = runOptions.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
        const completionSignal = await new Promise<{ ok: boolean }>((resolve, reject) => {
          let timer: NodeJS.Timeout | undefined;
          const cleanup = () => {
            if (timer) clearTimeout(timer);
            runOptions.signal?.removeEventListener?.('abort', onAbort);
          };
          const stopAndReject = (error: Error, event: string) => {
            if (!pending.has(jobId)) return;
            pending.delete(jobId);
            cleanup();
            log(event, { job: jobId, action: jobAction });
            void terminateHelper().then(() => reject(error), () => reject(error));
          };
          const onAbort = () => stopAndReject(getAbortError(runOptions.signal), 'openxml.job.cancelled');
          timer = setTimeout(() => {
            stopAndReject(new Error('Open XML 助手等待完成超时'), 'openxml.job.timeout');
          }, timeoutMs);
          pending.set(jobId, { resolve, reject, cleanup });
          runOptions.signal?.addEventListener?.('abort', onAbort, { once: true });
          if (runOptions.signal?.aborted) {
            onAbort();
            return;
          }
          try {
            sendRun(jobId);
          } catch (error) {
            cleanup();
            pending.delete(jobId);
            reject(error as Error);
          }
        });

        let result: RunJobResult;
        try {
          result = readResult(jobDir);
        } catch (error) {
          if (!completionSignal.ok) throw new Error('Open XML 助手执行失败，且没有 result.json');
          throw error;
        }
        if (!result?.ok) {
          const error = new Error(String(result?.error || 'Open XML 助手执行失败')) as Error & { code?: string };
          if (result?.errorKind === 'environment') error.code = OPENXML_ENVIRONMENT_ERROR_CODE;
          throw error;
        }
        return { ...result, jobDir };
      } catch (error) {
        (error as Error & { openxml?: unknown }).openxml = {
          action: jobAction,
          jobId,
          jobDir,
          requestPath: path.join(jobDir, 'request.json'),
          resultPath: path.join(jobDir, 'result.json'),
        };
        throw error;
      }
    }, runOptions.signal);
  }

  async function close(): Promise<void> {
    const waiters = [...pending.values()];
    pending.clear();
    for (const waiter of waiters) waiter.cleanup?.();
    await terminateHelper();
    for (const waiter of waiters) waiter.reject(new Error('Open XML 助手已关闭'));
  }

  return {
    runJob,
    close,
    isRunning: () => Boolean(child && !child.killed),
    workspaceDir,
    jobsDir,
    executablePath,
  };
}
