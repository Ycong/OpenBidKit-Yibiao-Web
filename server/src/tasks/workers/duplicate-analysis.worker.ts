// 查重分析 worker_threads 入口：在独立线程执行 CPU/FS 密集流水线，上报小节进度与完成状态。
import { parentPort, workerData } from 'node:worker_threads';
import { runDuplicatePipelineCore, type DuplicatePipelineInput } from './duplicate-analysis-core';

const port = parentPort;
if (!port) {
  throw new Error('duplicate-analysis worker 必须通过 worker_threads 启动');
}
const input = workerData as DuplicatePipelineInput;
runDuplicatePipelineCore(input, (section, partial) => {
  port.postMessage({ type: 'section', section, partial });
})
  .then((status) => {
    port.postMessage({ type: 'done', status });
    port.close();
  })
  .catch((error: unknown) => {
    port.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    port.close();
  });
