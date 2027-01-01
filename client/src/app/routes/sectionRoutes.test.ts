import assert from 'node:assert/strict';
import test from 'node:test';

import { getSectionBreadcrumb } from './sectionRoutes';

test('项目摘要面包屑使用中文标题而非内部 SectionId', () => {
  assert.deepEqual(getSectionBreadcrumb('project-summary', false), {
    groupLabel: undefined,
    title: '项目摘要',
  });
});

test('404 页面面包屑使用中文标题', () => {
  assert.deepEqual(getSectionBreadcrumb('not-found', false), {
    groupLabel: undefined,
    title: '页面不存在',
  });
});
