import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_EXPORT_FORMAT } from '../types/exportFormat';
import { resolvePageMetrics } from './pageMetrics';
import { planSectionSkeleton, resolveFigureBudget } from './sectionSkeleton';

test('版面度量兼容 Web 旧导出格式的段距与行距字段', () => {
  const metrics = resolvePageMetrics(DEFAULT_EXPORT_FORMAT);

  assert.ok(metrics.contentWidthCm > 0);
  assert.ok(metrics.contentHeightCm > 0);
  assert.ok(metrics.linesPerPage > 0);
  assert.ok(metrics.charsPerLine > 0);
  assert.ok(metrics.figurePageRatio.wide > 0);
});

test('小节骨架按目标字数给出配额、批次与可计算的预测分页', () => {
  const metrics = resolvePageMetrics(DEFAULT_EXPORT_FORMAT);
  const budget = resolveFigureBudget(metrics);
  const plan = planSectionSkeleton({
    metrics,
    headingLevel: 2,
    headingText: '施工方案与技术措施',
    targetChars: 1800,
    figureCount: budget.sizes.length ? 1 : 0,
    withList: true,
    withTable: true,
  });

  assert.ok(plan.blocks.length > 0);
  assert.ok(plan.plannedChars > 0);
  assert.ok(plan.simulation.pageCount > 0);
  assert.equal(plan.simulation.tailLines.length, plan.simulation.tailCm.length);
});
