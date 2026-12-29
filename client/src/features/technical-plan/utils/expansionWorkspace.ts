import type { OutlineItem, OutlineExpansionMode } from '../../../shared/types';
import { countReadableWords } from '../../../shared/utils/wordCount';
import type { ContentGenerationPlans, ContentGenerationSections } from '../types';

export type ExpansionTreeStatus = 'idle' | 'running' | 'success' | 'error' | 'partial';

export interface ExpansionOutlineRow {
  id: string;
  title: string;
  depth: number;
  isLeaf: boolean;
  status: ExpansionTreeStatus;
  statusLabel: string;
  words: number;
  content: string;
  restored: boolean;
  optimized: boolean;
  restoredSegments: number;
  sourceTitles: string[];
  childCount: number;
  parentTitles: string[];
}

export interface ExpansionWorkspaceModel {
  rows: ExpansionOutlineRow[];
  leaves: ExpansionOutlineRow[];
  leafCount: number;
  completedCount: number;
  optimizedCount: number;
  failedCount: number;
  totalWords: number;
  restoredCount: number;
}

function resolveLeafStatus(sectionStatus: string | undefined, hasContent: boolean): ExpansionTreeStatus {
  if (sectionStatus === 'running' || sectionStatus === 'error') return sectionStatus;
  if (sectionStatus === 'success') return 'success';
  return hasContent ? 'success' : 'idle';
}

function leafStatusLabel(status: ExpansionTreeStatus, restored: boolean, optimized: boolean): string {
  if (status === 'running') return '生成中';
  if (status === 'error') return '失败';
  if (status !== 'success') return '待生成';
  if (restored) return optimized ? '已扩写' : '已还原';
  return '已生成';
}

function groupStatusLabel(status: ExpansionTreeStatus): string {
  if (status === 'running') return '生成中';
  if (status === 'error') return '有失败';
  if (status === 'success') return '已完成';
  if (status === 'partial') return '部分完成';
  return '待生成';
}

function groupStatus(statuses: ExpansionTreeStatus[]): ExpansionTreeStatus {
  if (statuses.some((status) => status === 'running')) return 'running';
  if (statuses.some((status) => status === 'error')) return 'error';
  if (statuses.length && statuses.every((status) => status === 'success')) return 'success';
  if (statuses.some((status) => status === 'success')) return 'partial';
  return 'idle';
}

export function buildExpansionWorkspaceModel(input: {
  outline: OutlineItem[] | null | undefined;
  sections: ContentGenerationSections | null | undefined;
  plans: ContentGenerationPlans | null | undefined;
}): ExpansionWorkspaceModel {
  const sections = input.sections || {};
  const plans = input.plans || {};
  const rows: ExpansionOutlineRow[] = [];

  const visit = (items: OutlineItem[], depth: number, parentTitles: string[]): ExpansionOutlineRow[] => {
    const direct: ExpansionOutlineRow[] = [];
    for (const item of items || []) {
      const id = String(item.id || '');
      const title = String(item.title || '未命名章节');
      const children = Array.isArray(item.children) ? item.children : [];
      const section = sections[id];
      const material = plans[id]?.plan?.original_material;
      const content = String(section?.content || item.content || '');
      const hasContent = Boolean(content.trim());
      const restored = Boolean(material?.restored);
      const optimized = Boolean(material?.optimized);
      const sourceIds = Array.isArray(material?.source_ids) ? material.source_ids : [];
      const sourceTitles = Array.isArray(material?.source_titles)
        ? material.source_titles.map((title) => String(title || '')).filter(Boolean)
        : [];

      if (!children.length) {
        const status = resolveLeafStatus(section?.status, hasContent);
        const row: ExpansionOutlineRow = {
          id,
          title,
          depth,
          isLeaf: true,
          status,
          statusLabel: leafStatusLabel(status, restored, optimized),
          words: countReadableWords(content),
          content,
          restored,
          optimized,
          restoredSegments: sourceIds.length,
          sourceTitles,
          childCount: 0,
          parentTitles: [...parentTitles],
        };
        rows.push(row);
        direct.push(row);
        continue;
      }

      const row: ExpansionOutlineRow = {
        id,
        title,
        depth,
        isLeaf: false,
        status: 'idle',
        statusLabel: '',
        words: 0,
        content: '',
        restored: false,
        optimized: false,
        restoredSegments: 0,
        sourceTitles: [],
        childCount: children.length,
        parentTitles: [...parentTitles],
      };
      rows.push(row);
      const childRows = visit(children, depth + 1, [...parentTitles, title]);
      const status = groupStatus(childRows.map((child) => child.status));
      Object.assign(row, {
        status,
        statusLabel: groupStatusLabel(status),
        words: childRows.reduce((sum, child) => sum + child.words, 0),
        restored: childRows.length > 0 && childRows.every((child) => child.restored),
        optimized: childRows.length > 0 && childRows.every((child) => child.optimized),
        restoredSegments: childRows.reduce((sum, child) => sum + child.restoredSegments, 0),
        sourceTitles: Array.from(new Set(childRows.flatMap((child) => child.sourceTitles))),
      });
      direct.push(row);
    }
    return direct;
  };

  visit(input.outline || [], 0, []);
  const leaves = rows.filter((row) => row.isLeaf);
  return {
    rows,
    leaves,
    leafCount: leaves.length,
    completedCount: leaves.filter((row) => row.status === 'success').length,
    optimizedCount: leaves.filter((row) => row.status === 'success' && !(row.restored && !row.optimized)).length,
    failedCount: leaves.filter((row) => row.status === 'error').length,
    totalWords: leaves.reduce((sum, row) => sum + row.words, 0),
    restoredCount: leaves.filter((row) => row.restored).length,
  };
}

export function findExpansionOutlineItem(items: OutlineItem[] | null | undefined, id: string): OutlineItem | null {
  for (const item of items || []) {
    if (String(item.id || '') === id) return item;
    const found = findExpansionOutlineItem(item.children, id);
    if (found) return found;
  }
  return null;
}

export function normalizeOutlineExpansionMode(value: unknown): OutlineExpansionMode {
  return value === 'original-only' ? 'original-only' : 'ai-complement';
}

export function getExpansionPhaseLabel(phase?: string): string {
  const labels: Record<string, string> = {
    planning: '正文编排',
    restoring: '原方案还原',
    generating: '正文扩写',
    'outline-expanding': '正文补目录',
    expanding: '字数扩写',
    'original-auditing': '原方案覆盖核查',
    auditing: '一致性检查',
    'table-cleaning': '表格清理',
    'illustration-planning': '图片编排',
    'illustration-generating': '图片生成',
    done: '已完成',
  };
  return labels[String(phase || '')] || '处理中';
}

export function getExpansionTaskStatusLabel(status?: string): string {
  const labels: Record<string, string> = {
    running: '运行中',
    pausing: '暂停中',
    paused: '已暂停',
    success: '已完成',
    error: '失败',
  };
  return labels[String(status || '')] || '未开始';
}

export function formatRestorationRate(rate: number | null | undefined): string {
  return typeof rate === 'number' && Number.isFinite(rate) ? `${rate.toFixed(1)}%` : '—';
}
