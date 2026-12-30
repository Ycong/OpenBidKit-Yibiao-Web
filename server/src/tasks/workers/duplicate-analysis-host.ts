// 查重分析 Worker 主线程编排：创建 worker_threads、串行转发小节进度到主线程回调、
// AbortSignal 触发时立即 worker.terminate()（真取消，释放 worker 内存）。
import { Worker } from 'node:worker_threads';
import type { DuplicatePipelineInput, DuplicateSectionKey } from './duplicate-analysis-core';

export interface RunDuplicatePipelineInWorkerOptions {
  input: DuplicatePipelineInput;
  signal?: AbortSignal;
  /** 小节进度回调（主线程负责写库与 SSE 广播）；回调按到达顺序串行执行。 */
  onSection: (section: DuplicateSectionKey, partial: Record<string, unknown>) => Promise<void> | void;
  /** 测试注入：默认创建 duplicate-analysis.worker.ts worker。（与 workerData 传参） */
  createWorker?: (input: DuplicatePipelineInput) => Worker;
}

interface WorkerMessage {
  type?: string;
  section?: DuplicateSectionKey;
  partial?: Record<string, unknown>;
  status?: 'success' | 'error';
  message?: string;
}

function cancelledError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  const message = reason instanceof Error && reason.message ? reason.message : '后台任务已取消';
  const error = new Error(message) as Error & { code?: string };
  error.code = 'TASK_CANCELLED';
  return error;
}

export async function runDuplicatePipelineInWorker(
  options: RunDuplicatePipelineInWorkerOptions,
): Promise<'success' | 'error'> {
  const { input, signal, onSection } = options;
  if (signal?.aborted) throw cancelledError(signal);
  const worker = options.createWorker
    ? options.createWorker(input)
    : new Worker(new URL('./duplicate-analysis.worker.ts', import.meta.url), { workerData: input });

  return new Promise<'success' | 'error'>((resolve, reject) => {
    let settled = false;
    let finishing = false;
    let doneStatus: 'success' | 'error' | null = null;
    let chain: Promise<void> = Promise.resolve();
    let chainError: unknown = null;

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      worker.removeAllListeners();
    };
    const terminate = () => {
      try {
        void worker.terminate().catch(() => undefined);
      } catch {
        // ignore
      }
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      terminate();
      reject(error);
    };
    const succeed = async () => {
      if (settled || finishing) return;
      finishing = true;
      try {
        await chain;
      } catch (error) {
        chainError = chainError || error;
      }
      finishing = false;
      if (settled) return;
      if (chainError) {
        fail(chainError instanceof Error ? chainError : new Error(String(chainError)));
        return;
      }
      if (!doneStatus) {
        fail(new Error('查重分析 Worker 未返回完成状态'));
        return;
      }
      settled = true;
      cleanup();
      terminate();
      resolve(doneStatus);
    };
    const onAbort = () => fail(cancelledError(signal));
    signal?.addEventListener('abort', onAbort, { once: true });

    worker.on('message', (message: WorkerMessage) => {
      if (settled) return;
      if (message?.type === 'section' && message.section && message.partial) {
        const section = message.section;
        const partial = message.partial;
        chain = chain
          .then(async () => {
            if (!settled) await onSection(section, partial);
          })
          .catch((error: unknown) => {
            chainError = chainError || error;
          });
        return;
      }
      if (message?.type === 'done') {
        doneStatus = message.status === 'success' ? 'success' : 'error';
        void succeed();
        return;
      }
      if (message?.type === 'error') {
        fail(new Error(message.message || '查重分析 Worker 执行失败'));
      }
    });
    worker.on('error', (error: unknown) => {
      fail(error instanceof Error ? error : new Error(String(error)));
    });
    worker.on('exit', (code: number) => {
      if (settled) return;
      if (doneStatus) {
        void succeed();
        return;
      }
      fail(new Error(`查重分析 Worker 异常退出（退出码 ${code}）`));
    });
  });
}
