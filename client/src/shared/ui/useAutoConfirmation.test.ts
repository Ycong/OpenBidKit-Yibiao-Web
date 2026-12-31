import assert from 'node:assert/strict';
import test from 'node:test';

import { isAutoAnswerAllowed } from './useAutoConfirmation';

test('auto_answer=false 时必须人工确认，其余情况保留自动确认能力', () => {
  assert.equal(isAutoAnswerAllowed({ auto_answer: false }), false);
  assert.equal(isAutoAnswerAllowed({ auto_answer: true }), true);
  assert.equal(isAutoAnswerAllowed({}), true);
  assert.equal(isAutoAnswerAllowed(null), true);
});
