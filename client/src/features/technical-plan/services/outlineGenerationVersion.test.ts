import assert from 'node:assert/strict';
import test from 'node:test';
import { outlineGenerationVersionForWorkflow } from './outlineGenerationVersion';

test('目录生成默认使用 V2，原方案扩写保留 legacy 回退', () => {
  assert.equal(outlineGenerationVersionForWorkflow('technical-plan'), 'v2');
  assert.equal(outlineGenerationVersionForWorkflow('existing-plan-expansion'), undefined);
});
