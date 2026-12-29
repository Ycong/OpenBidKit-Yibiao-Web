// 暗标检查/修复报告的结构映射（Web 版，对齐桌面 blindCheckTask.cjs / blindCheckFixTask.cjs 的 mapReport / mapFixReport）。
import type {
  BlindCheckCategory,
  BlindCheckFindingGroup,
  BlindCheckFixResultState,
  BlindCheckSeverity,
  BlindCheckSummary,
} from './types';

export interface MappedBlindCheckReport {
  summary: BlindCheckSummary;
  stats: {
    paragraphs: number;
    bodyParagraphs: number;
    tableParagraphs: number;
    tables: number;
    sections: number;
    tocEntries: number;
    headings: number;
    headingSources: Record<string, number>;
    coverParagraphs: number;
    images: number;
    imageFormats: Record<string, number>;
    vectorImages: number;
    rulesChecked: number;
    durationMs: number;
  };
  ruleErrors: string[];
  groups: BlindCheckFindingGroup[];
  headingFallback: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function numberOrZero(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function recordOfNumbers(value: unknown): Record<string, number> {
  const source = asRecord(value);
  const result: Record<string, number> = {};
  for (const [key, item] of Object.entries(source)) result[key] = numberOrZero(item);
  return result;
}

export function mapReport(report: unknown): MappedBlindCheckReport {
  const root = asRecord(report);
  const summary = asRecord(root.summary);
  const stats = asRecord(root.stats);
  return {
    summary: {
      high: numberOrZero(summary.high),
      medium: numberOrZero(summary.medium),
      low: numberOrZero(summary.low),
      total: numberOrZero(summary.total),
    },
    stats: {
      paragraphs: numberOrZero(stats.paragraphs),
      bodyParagraphs: numberOrZero(stats.body_paragraphs),
      tableParagraphs: numberOrZero(stats.table_paragraphs),
      tables: numberOrZero(stats.tables),
      sections: numberOrZero(stats.sections),
      tocEntries: numberOrZero(stats.toc_entries),
      headings: numberOrZero(stats.headings),
      headingSources: recordOfNumbers(stats.heading_sources),
      coverParagraphs: numberOrZero(stats.cover_paragraphs),
      images: numberOrZero(stats.images),
      imageFormats: recordOfNumbers(stats.image_formats),
      vectorImages: numberOrZero(stats.vector_images),
      rulesChecked: numberOrZero(stats.rules_checked),
      durationMs: numberOrZero(stats.duration_ms),
    },
    ruleErrors: Array.isArray(root.rule_errors) ? root.rule_errors.map(String) : [],
    groups: (Array.isArray(root.groups) ? root.groups : []).map((group, index) => {
      const item = asRecord(group);
      return {
        id: `g${index}`,
        ruleId: String(item.rule_id || ''),
        ruleTitle: String(item.rule_title || ''),
        category: String(item.category || 'other') as BlindCheckCategory,
        severity: (String(item.severity || 'low') as BlindCheckSeverity),
        message: String(item.message || ''),
        candidate: Boolean(item.candidate),
        count: numberOrZero(item.count),
        samples: (Array.isArray(item.samples) ? item.samples : []).map((sample) => {
          const value = asRecord(sample);
          return {
            where: String(value.where || ''),
            text: String(value.text || ''),
            detail: String(value.detail || ''),
            origin: String(value.origin || ''),
            hint: String(value.hint || ''),
          };
        }),
        items: (Array.isArray(item.items) ? item.items : []).map((sample) => {
          const value = asRecord(sample);
          return {
            where: String(value.where || ''),
            text: String(value.text || ''),
            detail: String(value.detail || ''),
            locator: String(value.locator || ''),
          };
        }),
      };
    }),
    headingFallback: root.heading_fallback !== false,
  };
}

export function summaryOfGroups(groups: BlindCheckFindingGroup[], ruleIds?: Set<string>): BlindCheckSummary {
  const summary: BlindCheckSummary = { high: 0, medium: 0, low: 0, total: 0 };
  for (const group of groups) {
    if (ruleIds && !ruleIds.has(group.ruleId)) continue;
    const count = Math.max(0, Number(group.count) || 0);
    if (group.severity === 'high') summary.high += count;
    else if (group.severity === 'medium') summary.medium += count;
    else summary.low += count;
    summary.total += count;
  }
  return summary;
}

export function mapFixReport(report: unknown): Partial<BlindCheckFixResultState> {
  const root = asRecord(report);
  const after = mapReport(root.after);
  const validation = asRecord(root.validation);
  const fixesSource = asRecord(root.fixes);
  const fixes: Record<string, number> = {};
  for (const [ruleId, count] of Object.entries(fixesSource)) fixes[ruleId] = numberOrZero(count);
  return {
    headingFallback: root.heading_fallback !== false,
    sourceBytes: numberOrZero(root.source_bytes),
    outputBytes: numberOrZero(root.output_bytes),
    fixes,
    notes: Array.isArray(root.notes) ? root.notes.map(String) : [],
    validation: {
      checked: Boolean(validation.checked),
      skippedReason: String(validation.skipped_reason || ''),
      originalErrors: numberOrZero(validation.original_errors),
      fixedErrors: numberOrZero(validation.fixed_errors),
    },
    afterSummary: after.summary,
    afterStats: after.stats,
    groups: after.groups,
  };
}
