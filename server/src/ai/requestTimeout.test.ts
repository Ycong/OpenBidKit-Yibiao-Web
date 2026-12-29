import assert from 'node:assert/strict';
import test from 'node:test';
import { AI_REQUEST_TIMEOUT_MS, createTimeoutErrorForTest } from './service';
import { isRetryableAiRequestError, runWithAiRetry } from './retry';

test('AI 单次请求默认超时为 300 秒', () => {
  assert.equal(AI_REQUEST_TIMEOUT_MS, 300000);
});

test('超时错误标记为不可重试', () => {
  const error = createTimeoutErrorForTest();
  assert.equal(error.name, 'AbortError');
  assert.equal((error as any).aiRequestRetryable, false);
  assert.equal(isRetryableAiRequestError(error), false);
});

test('超时后 runWithAiRetry 不再重试，只执行一次', async () => {
  const error = createTimeoutErrorForTest();
  let attempts = 0;
  await assert.rejects(
    runWithAiRetry(async () => {
      attempts += 1;
      throw error;
    }),
    (thrown: any) => thrown === error,
  );
  assert.equal(attempts, 1);
});

test('网络类瞬时错误仍保持可重试', async () => {
  const networkError: any = new Error('fetch failed');
  networkError.code = 'ECONNRESET';
  assert.equal(isRetryableAiRequestError(networkError), true);
});
