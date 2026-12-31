import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AUTO_CONFIRMATION_DELAY_MS,
  isAutoAnswerAllowed,
  readAutoConfirmationEnabled,
  writeAutoConfirmationEnabled,
} from './useAutoConfirmation';

test('自动采用默认关闭，开启后写入 localStorage 并可再次关闭', () => {
  const store = new Map<string, string>();
  globalThis.window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    },
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  } as unknown as Window & typeof globalThis;

  try {
    assert.equal(readAutoConfirmationEnabled(), false);
    writeAutoConfirmationEnabled(true);
    assert.equal(readAutoConfirmationEnabled(), true);
    writeAutoConfirmationEnabled(false);
    assert.equal(readAutoConfirmationEnabled(), false);
    assert.equal(AUTO_CONFIRMATION_DELAY_MS, 8_000);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test('auto_answer=false 时必须人工确认，其余情况保留自动确认能力', () => {
  assert.equal(isAutoAnswerAllowed({ auto_answer: false }), false);
  assert.equal(isAutoAnswerAllowed({ auto_answer: true }), true);
  assert.equal(isAutoAnswerAllowed({}), true);
  assert.equal(isAutoAnswerAllowed(null), true);
});
