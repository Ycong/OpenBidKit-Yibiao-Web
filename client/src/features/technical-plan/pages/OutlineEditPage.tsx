import * as Dialog from '@radix-ui/react-dialog';
import { Settings as SettingsIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, DragEvent } from 'react';
import { useToast } from '../../../shared/ui';
import { Badge, Button } from '../../../shared/ui/primitives';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { describeAgentV2State } from '../utils/agentV2';
import BusinessTemplateFieldsDialog from '../components/BusinessTemplateFieldsDialog';
import BidTemplateSourceDialog from '../components/BidTemplateSourceDialog';
import AiAdjustmentDialog from '../components/AiAdjustmentDialog';
import type { BidTemplateFieldDefinition, BidTemplateMetaInfo, BidTemplateRuleTableFill, BidTemplateTenderSource } from '../../../shared/api/technical-plan';
import type { BackgroundTaskState, SaveOutlineRequest, TechnicalPlanState, TechnicalPlanWorkflowKind } from '../types';
import type { KnowledgeBaseIndex, KnowledgeDocument } from '../../knowledge-base/types';
import type {
  OutlineData,
  OutlineExpansionMode,
  OutlineItem,
  OutlineMode,
  OutlineWordControlOptions,
  ProposalStructureCoverage,
  ProposalStructureCoverageItem,
  ProposalStructureCoverageStatus,
} from '../../../shared/types';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
import { DEFAULT_EXPORT_FORMAT } from '../../../shared/types/exportFormat';
import { formatOutlineTitle } from '../../../shared/utils/outlineNumbering';
import { outlineGenerationVersionForWorkflow } from '../services/outlineGenerationVersion';

/** 可自动生成表格正文的商务类叶子内容模式（与服务端 businessTables.ts 保持一致）。 */
const BUSINESS_TABLE_CONTENT_MODES = new Set(['rule-page', 'bid-opening-summary', 'priced-boq', 'itemized-pricing', 'energy-eco-list', 'product-config-list']);

function collectBusinessTableLeaves(items: OutlineItem[] | undefined): OutlineItem[] {
  const leaves: OutlineItem[] = [];
  const walk = (list: OutlineItem[] | undefined) => {
    for (const item of list || []) {
      const children = item.children || [];
      if (children.length) {
        walk(children);
        continue;
      }
      const mode = String((item as { contentMode?: string; content_mode?: string }).contentMode
        ?? (item as { content_mode?: string }).content_mode ?? '');
      if (BUSINESS_TABLE_CONTENT_MODES.has(mode)) leaves.push(item);
    }
  };
  walk(items);
  return leaves;
}

/** P1-7：只统计叶子节点中的待分类项，与服务端 buildClassificationTargets 的筛选口径一致。 */
function collectUnclassifiedLeafCount(items: OutlineItem[] | undefined): number {
  let count = 0;
  const walk = (list: OutlineItem[] | undefined) => {
    for (const item of list || []) {
      const children = item.children || [];
      if (children.length) {
        walk(children);
        continue;
      }
      const mode = String((item as { contentMode?: string; content_mode?: string }).contentMode
        ?? (item as { content_mode?: string }).content_mode ?? '');
      if (mode === 'unclassified') count += 1;
    }
  };
  walk(items);
  return count;
}

interface OutlineEditPageProps {
  workflowKind: TechnicalPlanWorkflowKind;
  projectOverview: string;
  techRequirements: string;
  outlineMode: OutlineMode;
  outlineExpansionMode: OutlineExpansionMode;
  referenceKnowledgeDocumentIds: string[];
  mirrorProcurementEnabled: boolean;
  outlineWordControlOptions?: OutlineWordControlOptions;
  outlineData: OutlineData | null;
  task?: BackgroundTaskState;
  classificationTask?: BackgroundTaskState;
  bidTemplateExtractionTask?: BackgroundTaskState;
  bidTemplateRuleTablesTask?: BackgroundTaskState;
  bidTemplateAutoFillTask?: BackgroundTaskState;
  businessTablesGenerationTask?: BackgroundTaskState;
  outlineAdjustmentTask?: BackgroundTaskState;
  contentTaskStatus?: BackgroundTaskState['status'];
  onOutlineConfigChange: (config: { referenceKnowledgeDocumentIds: string[]; outlineMode: OutlineMode; outlineExpansionMode: OutlineExpansionMode; mirrorProcurementEnabled: boolean; outlineWordControlOptions: OutlineWordControlOptions }) => void;
  onOutlineSaved: (request: SaveOutlineRequest) => Promise<void>;
  onSortGuardChange?: (guard: OutlineSortGuard | null) => void;
  onOutlineStatePatch?: (patch: Partial<TechnicalPlanState>) => void;
}

interface OutlineSortGuard {
  hasUnsavedSort: () => boolean;
  saveSort: () => Promise<void>;
  discardSort: () => void;
}

interface RenumberResult {
  outline: OutlineItem[];
  idMap: Record<string, string>;
}

interface OutlineLocation {
  parentId: string | null;
  level: number;
  index: number;
}

interface DropTargetState {
  itemId: string;
  position: 'before' | 'after';
  valid: boolean;
}

const emptyKnowledgeIndex: KnowledgeBaseIndex = { folders: [], documents: [] };
const DEFAULT_OUTLINE_WORD_CONTROL_OPTIONS: OutlineWordControlOptions = {
  minWordsWan: 0,
  maxWordsWan: 0,
  wordsPerSectionWan: 0,
  forceSectionWords: false,
};
const outlineModeLabels: Record<OutlineMode, string> = {
  aligned: '技术方案（评分对齐）',
  'response-file': '完整投标文件',
  'standalone-technical': '技术文件独立成册',
  'standalone-business': '商务标独立成册',
};
const bidTemplateModeLabels: Record<string, string> = {
  'template-fill': '通用模板填写',
  'bid-letter': '投标书/投标函',
  'policy-declaration': '政策类声明函',
  'product-config-list': '投标产品配置清单',
  'priced-boq': '已标价工程量清单',
  'bid-opening-summary': '开标一览表',
  'itemized-pricing': '开标分项一览表',
  'energy-eco-list': '节能环保清单',
  'rule-page': '规则和页码',
  'manual-fill': '人工填写',
  'engineering-appendix': '工程附表',
};
const outlineModeOptions: Array<{ value: OutlineMode; title: string; description: string }> = [
  {
    value: 'aligned',
    title: outlineModeLabels.aligned,
    description: '按技术评分项生成技术方案目录（默认方式）。',
  },
  {
    value: 'response-file',
    title: outlineModeLabels['response-file'],
    description: '按招标文件格式章节/响应文件要求生成完整投标文件目录，覆盖商务、报价与技术方案。',
  },
  {
    value: 'standalone-technical',
    title: outlineModeLabels['standalone-technical'],
    description: '只保留技术方案正文与工程附表类章节，适合技术文件单独成册。',
  },
  {
    value: 'standalone-business',
    title: outlineModeLabels['standalone-business'],
    description: '只保留商务、资格、报价类章节，适合商务标单独成册。',
  },
];
const outlineExpansionModeLabels: Record<OutlineExpansionMode, string> = {
  'original-only': '仅使用原方案目录',
  'ai-complement': 'AI基于原方案补充',
};
const outlineExpansionModeOptions: Array<{ value: OutlineExpansionMode; title: string; description: string }> = [
  {
    value: 'original-only',
    title: outlineExpansionModeLabels['original-only'],
    description: '提取并补漏原方案目录后直接作为新目录；知识库不参与目录补充，但会用于后续全局事实和正文生成。',
  },
  {
    value: 'ai-complement',
    title: outlineExpansionModeLabels['ai-complement'],
    description: '保留原方案一级目录，在其基础上补充招标评分项缺口，并可继续使用知识库增强。',
  },
];

const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';
const OUTLINE_COMMAND_BAR = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-[18px] rounded-lg border border-line bg-surface p-[22px_24px] shadow-sm max-[1100px]:grid-cols-1';
const OUTLINE_COMMAND_ACTIONS = 'flex items-center gap-2.5 max-[860px]:justify-start';
const OUTLINE_CONFIG_ACTION = 'grid h-[42px] w-[42px] place-items-center rounded-lg border border-brand-subtle bg-brand-subtle text-brand hover:border-brand/30 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-5 [&_svg]:w-5 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.8] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]';
const OUTLINE_WORKSPACE = 'grid min-h-0 grid-cols-[300px_minmax(360px,1fr)_340px] overflow-hidden rounded-lg border border-line bg-surface shadow-sm max-[1100px]:h-auto max-[1100px]:grid-cols-1';
const OUTLINE_RESULT_HEAD = 'flex items-center justify-between gap-3 border-b border-line px-5 py-[18px] [&_strong]:text-lg [&_strong]:text-ink [&_span]:text-[13px] [&_span]:text-ink-muted';
const OUTLINE_PROGRESS_PANEL = 'grid min-h-0 min-w-0 border-r border-line bg-surface max-[1100px]:border-r-0 max-[1100px]:border-b';
const OUTLINE_TREE_PANEL = 'grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)]';
const OUTLINE_DETAIL_PANEL = 'grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] border-l border-line bg-surface max-[1100px]:border-l-0 max-[1100px]:border-b';
const OUTLINE_TREE_LIST = 'overflow-auto px-3 pb-3 pt-2.5 max-[1100px]:max-h-[520px]';
const OUTLINE_PROGRESS_LOG = 'grid content-start gap-3 overflow-auto p-[18px] [scroll-padding-top:18px] [scrollbar-gutter:stable] max-[1100px]:max-h-[520px]';
const OUTLINE_DETAIL_BODY = 'grid content-start gap-[18px] overflow-auto p-[22px] max-[1100px]:max-h-[520px]';
const OUTLINE_EMPTY_STATE = 'grid min-h-[360px] content-center justify-items-center bg-surface p-12 text-center [&>strong]:text-xl [&>strong]:text-ink [&>p]:m-0 [&>p]:mt-3 [&>p]:max-w-[520px] [&>p]:leading-[1.8] [&>p]:text-ink-secondary';

const OUTLINE_BID_STATUS = 'mt-2.5 text-xs text-ink-secondary [&>summary]:cursor-pointer [&>summary]:text-ink';
const OUTLINE_BID_STATUS_BODY = 'mt-2 grid max-h-[220px] gap-2 overflow-auto rounded-lg border border-brand-subtle bg-surface-subtle p-[10px_12px]';
const OUTLINE_BID_LIST = 'm-0 pl-[18px]';
const OUTLINE_BID_CHAPTERS = 'm-0 grid gap-0.5 pl-[18px]';
const OUTLINE_BID_NOTE = 'm-0 text-ink-secondary';
const OUTLINE_BID_WARNINGS = 'text-[var(--status-warning)] [&_ul]:m-0 [&_ul]:pl-[18px]';

const OUTLINE_KNOWLEDGE_EMPTY = 'rounded-lg border border-dashed border-line-strong bg-surface-subtle p-[18px] text-center text-xs text-ink-muted';
const OUTLINE_KNOWLEDGE_EMPTY_COMPACT = 'rounded-[10px] border border-dashed border-line-strong bg-surface-subtle p-[14px_10px] text-center text-xs text-ink-muted';
const OUTLINE_KNOWLEDGE_ACTION = 'rounded-lg border border-brand-subtle bg-brand-subtle px-[7px] py-1 text-xs font-bold text-brand transition-colors disabled:cursor-not-allowed disabled:opacity-[0.45]';
const OUTLINE_KNOWLEDGE_SEARCH = 'h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px] text-ink outline-none focus:border-brand/50 focus:shadow-[0_0_0_3px_var(--brand-subtle)] disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:opacity-[0.68]';
const OUTLINE_KNOWLEDGE_BROWSER = 'flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-surface-subtle';
const OUTLINE_KNOWLEDGE_PANE_HEAD = 'flex h-[38px] flex-[0_0_38px] items-center justify-between gap-2 border-b border-line px-2.5';
const OUTLINE_KNOWLEDGE_FOLDER_LIST = 'grid min-h-0 flex-[1_1_0] content-start gap-1.5 self-stretch overflow-auto p-2 [scrollbar-gutter:stable]';
const OUTLINE_KNOWLEDGE_FOLDER = 'grid gap-1 overflow-visible rounded-[10px] border border-line bg-surface p-0';
const OUTLINE_KNOWLEDGE_FOLDER_HEAD = 'grid min-h-[34px] grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-2 py-1.5';
const OUTLINE_KNOWLEDGE_FOLDER_TOGGLE = 'flex min-w-0 items-center gap-1.5 border-0 bg-transparent p-0 text-left text-ink transition-colors enabled:hover:text-brand disabled:cursor-default';
const OUTLINE_KNOWLEDGE_DOC_LIST = 'grid gap-px px-1.5 pb-1.5';
const OUTLINE_KNOWLEDGE_DOC = 'grid min-h-[30px] cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-[7px] rounded-lg border-0 px-[7px] py-[5px] hover:bg-brand-subtle';
const OUTLINE_KNOWLEDGE_SELECTED_PANE = 'grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-lg border border-line bg-surface-subtle';
const OUTLINE_KNOWLEDGE_SELECTED_LIST = 'grid min-h-0 content-start gap-1.5 self-stretch overflow-auto p-2 [scrollbar-gutter:stable]';
const OUTLINE_KNOWLEDGE_SELECTED_ITEM = 'grid min-h-8 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-[10px] border border-line bg-surface px-2 py-1.5';
const OUTLINE_KNOWLEDGE_STRONG = 'min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-ink';
const OUTLINE_KNOWLEDGE_SMALL = 'whitespace-nowrap text-xs text-ink-muted';
const OUTLINE_KNOWLEDGE_GRID = 'grid h-full min-h-0 grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(150px,0.44fr)] gap-2.5 overflow-hidden max-[860px]:grid-rows-[minmax(0,1.35fr)_minmax(150px,0.65fr)]';

const OUTLINE_CONFIG_CARD = 'fixed left-1/2 top-1/2 z-[101] grid h-[min(820px,calc(100vh_-_40px))] w-[min(1220px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[minmax(0,1fr)_auto] gap-[18px] overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg focus:outline-none max-[860px]:h-[calc(100vh_-_28px)] max-[860px]:w-[calc(100vw_-_28px)] max-[860px]:gap-3.5 max-[860px]:p-5';
const OUTLINE_CONFIG_BODY = 'grid min-h-0 grid-cols-[minmax(320px,0.92fr)_minmax(0,1fr)] gap-[18px] overflow-hidden max-[860px]:grid-cols-1 max-[860px]:grid-rows-[auto_minmax(360px,1fr)] max-[860px]:overflow-auto';
const OUTLINE_CONFIG_LEFT = 'flex min-h-0 flex-col gap-3.5 overflow-auto pr-1 [scrollbar-gutter:stable] max-[860px]:overflow-visible max-[860px]:pr-0';
const OUTLINE_CONFIG_SECTION = 'grid min-h-0 gap-3';
const OUTLINE_CONFIG_HEAD = 'flex items-center justify-between gap-3';
const OUTLINE_CONFIG_ACTIONS = 'flex flex-none flex-wrap items-center justify-end gap-2.5 border-t border-line pt-3.5';
const OUTLINE_EXPANSION_SWITCH = 'grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1';
const OUTLINE_EXPANSION_OPTION = 'grid min-h-[92px] gap-1.5 rounded-lg border p-3.5 text-left text-ink-secondary transition-[background,border-color,box-shadow,color,transform] duration-[140ms] enabled:hover:border-brand/30 enabled:hover:bg-brand-subtle disabled:cursor-not-allowed disabled:opacity-[0.55]';
const OUTLINE_SWITCH_WRAPPER = 'relative inline-flex h-[34px] w-[58px] items-center justify-self-end';
const OUTLINE_SWITCH_INPUT = 'peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0';
const OUTLINE_SWITCH_TRACK = 'pointer-events-none absolute inset-0 block rounded-full border border-line-strong bg-brand-subtle shadow-sm transition-[background,border-color,box-shadow] duration-150 peer-checked:border-brand/35 peer-checked:bg-surface peer-checked:shadow-sm peer-focus-visible:[outline:3px_solid_var(--brand-subtle)] peer-focus-visible:[outline-offset:3px]';
const OUTLINE_SWITCH_THUMB = 'pointer-events-none relative ml-1 block h-[26px] w-[26px] rounded-full bg-surface shadow-sm transition-transform duration-200 peer-checked:translate-x-6';
const OUTLINE_WORD_CONTROL = 'grid min-h-0 gap-3 rounded-lg border border-line bg-surface-subtle p-4';
const OUTLINE_WORD_INPUT = 'w-full min-w-0 rounded-lg border border-line bg-surface px-[11px] py-2.5 text-ink outline-none focus:border-brand/45 focus:shadow-[0_0_0_3px_var(--brand-subtle)]';
const OUTLINE_FIELD = 'w-full rounded-lg border border-line bg-surface p-[12px_14px] text-ink outline-none disabled:cursor-not-allowed disabled:bg-brand-subtle disabled:text-ink-secondary';

const OUTLINE_TREE_ITEM_BASE = 'relative mb-[3px] grid w-full items-stretch gap-1.5 rounded-[10px] border px-[5px] py-[3px] text-left transition-[background,border-color,box-shadow,color,transform] duration-[140ms] hover:border-brand-subtle hover:bg-surface hover:shadow-sm';
const OUTLINE_DROP_BEFORE = "before:absolute before:left-2.5 before:right-2.5 before:top-[-5px] before:z-[1] before:h-[3px] before:rounded-full before:bg-brand before:shadow-[0_0_0_3px_var(--brand-subtle)] before:content-['']";
const OUTLINE_DROP_AFTER = "after:absolute after:bottom-[-5px] after:left-2.5 after:right-2.5 after:z-[1] after:h-[3px] after:rounded-full after:bg-brand after:shadow-[0_0_0_3px_var(--brand-subtle)] after:content-['']";
const OUTLINE_TREE_TOGGLE = 'inline-flex h-[26px] w-[26px] items-center justify-center rounded-lg border text-xs font-black transition-[transform,background] duration-[160ms] focus-visible:bg-brand-subtle focus-visible:outline-none disabled:cursor-default enabled:hover:bg-brand-subtle';
const OUTLINE_TREE_CONTENT = 'flex min-w-0 items-center justify-between gap-1.5 border-0 bg-transparent py-0.5 pl-0 pr-[3px] text-left transition-[background,border-color,box-shadow,color,transform] duration-[140ms] focus-visible:outline-none';
const OUTLINE_TREE_TOOL = 'rounded-full border border-brand-subtle bg-brand-subtle px-2.5 py-[7px] text-xs font-extrabold text-brand transition-colors disabled:cursor-not-allowed disabled:opacity-[0.48]';
const OUTLINE_TREE_TOOL_NEUTRAL = 'rounded-full border border-transparent bg-surface px-2.5 py-[7px] text-xs font-extrabold text-ink shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-[0.48]';
const OUTLINE_DRAG_HANDLE = 'inline-flex h-[26px] w-5 items-center justify-center text-sm font-black tracking-[-0.18em] text-ink-secondary';

const COVERAGE_BADGE = 'inline-flex min-h-5 items-center justify-center whitespace-nowrap rounded-full px-[7px] py-[3px] text-[11px] font-black leading-none';
const COVERAGE_BADGE_TONE: Record<ProposalStructureCoverageStatus, string> = {
  covered: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  repaired: 'bg-brand-subtle text-brand',
  partial: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  missing: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
};
const COVERAGE_PILL = 'inline-flex min-h-6 items-center justify-center whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-black leading-none';
const COVERAGE_PILL_TONE: Record<ProposalStructureCoverageStatus, string> = {
  covered: 'border-[var(--status-success)]/25 bg-[var(--status-success-bg)] text-[var(--status-success)]',
  repaired: 'border-brand/25 bg-brand-subtle text-brand',
  partial: 'border-[var(--status-warning)]/25 bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  missing: 'border-[var(--status-danger)]/20 bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
};
const COVERAGE_DETAIL_ROW = 'grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-2 rounded-lg border border-line bg-surface-subtle px-2.5 py-2 text-left transition-[border-color,box-shadow] duration-150 hover:border-brand-subtle hover:shadow-sm focus-visible:border-brand-subtle focus-visible:shadow-sm focus-visible:outline-none [&>span]:rounded-full [&>span]:px-2 [&>span]:py-1 [&>span]:text-[11px] [&>span]:font-black [&>span]:leading-none [&_em]:text-xs [&_em]:not-italic [&_em]:font-black [&_em]:text-ink-secondary [&_p]:min-w-0 [&_p]:overflow-hidden [&_p]:text-ellipsis [&_p]:whitespace-nowrap [&_p]:text-xs [&_p]:font-extrabold [&_p]:text-ink';
const COVERAGE_DETAIL_ROW_TONE: Record<ProposalStructureCoverageStatus, string> = {
  covered: '[&>span]:bg-[var(--status-success-bg)] [&>span]:text-[var(--status-success)]',
  repaired: '[&>span]:bg-brand-subtle [&>span]:text-brand',
  partial: '[&>span]:bg-[var(--status-warning-bg)] [&>span]:text-[var(--status-warning)]',
  missing: '[&>span]:bg-[var(--status-danger-bg)] [&>span]:text-[var(--status-danger)]',
};

const OUTLINE_COVERAGE_DIALOG = 'fixed left-1/2 top-1/2 z-[102] grid min-h-0 w-[min(1060px,calc(100vw_-_40px))] max-h-[min(760px,calc(100vh_-_40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-4 overflow-hidden rounded-[10px] border border-line bg-surface p-7 text-ink shadow-2xl focus:outline-none max-[860px]:max-h-[calc(100vh_-_24px)] max-[860px]:w-[min(760px,calc(100vw_-_24px))] max-[860px]:p-5';
const OUTLINE_COVERAGE_DIALOG_STATS = 'flex max-w-[420px] flex-none flex-wrap items-center justify-end gap-2 pt-0.5 max-[860px]:max-w-none max-[860px]:justify-start';
const OUTLINE_COVERAGE_SOURCE = 'grid gap-2 rounded-lg border border-l-4 border-line border-l-brand bg-surface p-[14px_16px]';
const OUTLINE_COVERAGE_TABLE_WRAP = 'min-h-0 overflow-auto rounded-lg border border-line bg-surface';
const OUTLINE_COVERAGE_TABLE = 'w-full min-w-[900px] border-separate border-spacing-0 text-[13px] [&_th]:sticky [&_th]:top-0 [&_th]:z-[1] [&_th]:border-b [&_th]:border-line [&_th]:bg-brand-subtle [&_th]:p-[12px_14px] [&_th]:text-left [&_th]:align-top [&_th]:text-xs [&_th]:font-black [&_th]:text-ink-secondary [&_td]:border-b [&_td]:border-line [&_td]:p-[12px_14px] [&_td]:text-left [&_td]:align-top [&_th:first-child]:w-16 [&_th:first-child]:text-center [&_td:first-child]:w-16 [&_td:first-child]:text-center [&_td:nth-child(2)]:w-[22%] [&_td:nth-child(2)]:font-extrabold [&_td:nth-child(2)]:text-ink [&_td:nth-child(3)]:w-24 [&_td:nth-child(4)]:w-[26%] [&_tbody_tr]:cursor-pointer [&_tbody_tr]:transition-[background,box-shadow] [&_tbody_tr]:duration-150 [&_tbody_tr:hover]:bg-brand-subtle [&_tbody_tr:hover]:outline-none [&_tbody_tr:focus-visible]:bg-brand-subtle [&_tbody_tr:focus-visible]:outline-none';
const OUTLINE_COVERAGE_FOOTER = 'flex items-center justify-between gap-4 pt-0.5 max-[860px]:flex-col max-[860px]:items-stretch';
function collectOutlineIds(items: OutlineItem[], ids = new Set<string>()) {
  items.forEach((item) => {
    ids.add(item.id);
    if (item.children?.length) {
      collectOutlineIds(item.children, ids);
    }
  });
  return ids;
}

function collectRootIds(items: OutlineItem[]) {
  return new Set(items.map((item) => item.id));
}

function collectCoverageByNodeId(coverage: ProposalStructureCoverage | null | undefined) {
  const map = new Map<string, ProposalStructureCoverageItem[]>();
  coverage?.items?.forEach((item) => {
    item.matches?.forEach((match) => {
      if (!match.node_id) return;
      const next = map.get(match.node_id) || [];
      next.push(item);
      map.set(match.node_id, next);
    });
  });
  return map;
}

function findOutlineAncestorIds(items: OutlineItem[], targetId: string, parents: string[] = []): string[] | null {
  for (const item of items) {
    if (item.id === targetId) {
      return parents;
    }
    if (item.children?.length) {
      const found = findOutlineAncestorIds(item.children, targetId, [...parents, item.id]);
      if (found) return found;
    }
  }
  return null;
}

function getCoverageStatusLabel(status: ProposalStructureCoverageStatus) {
  if (status === 'covered') return '已覆盖';
  if (status === 'repaired') return '已修复';
  if (status === 'partial') return '待复核';
  return '缺失';
}

function isCoverageItemMatchedToNode(item: ProposalStructureCoverageItem | null | undefined, nodeId: string) {
  return Boolean(item?.matches?.some((match) => match.node_id === nodeId));
}

function subtreeHasContent(item: OutlineItem): boolean {
  if (item.content?.trim()) {
    return true;
  }
  return Boolean(item.children?.some((child) => subtreeHasContent(child)));
}

function formatDuration(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function normalizeWordWan(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number * 100) / 100 : 0;
}

function normalizeOutlineWordControlOptions(value: Partial<OutlineWordControlOptions> | undefined): OutlineWordControlOptions {
  return {
    minWordsWan: normalizeWordWan(value?.minWordsWan),
    maxWordsWan: normalizeWordWan(value?.maxWordsWan),
    wordsPerSectionWan: normalizeWordWan(value?.wordsPerSectionWan),
    forceSectionWords: value?.forceSectionWords === true,
  };
}

function renumberOutlineItemsWithIdMap(items: OutlineItem[], parentPrefix = ''): RenumberResult {
  const idMap: Record<string, string> = {};
  const outline = items.map((item, index) => {
    const id = parentPrefix ? `${parentPrefix}.${index + 1}` : `${index + 1}`;
    const childResult = item.children?.length ? renumberOutlineItemsWithIdMap(item.children, id) : null;
    idMap[item.id] = id;
    if (childResult) {
      Object.assign(idMap, childResult.idMap);
    }
    return {
      ...item,
      id,
      children: childResult?.outline,
    };
  });

  return { outline, idMap };
}

function createIdentityIdMap(items: OutlineItem[], idMap: Record<string, string> = {}) {
  items.forEach((item) => {
    idMap[item.id] = item.id;
    if (item.children?.length) {
      createIdentityIdMap(item.children, idMap);
    }
  });
  return idMap;
}

function composeIdMap(baseMap: Record<string, string>, stepMap: Record<string, string>) {
  return Object.fromEntries(Object.entries(baseMap).map(([oldId, currentId]) => [oldId, stepMap[currentId] || currentId]));
}

function findOutlineLocation(items: OutlineItem[], itemId: string, parentId: string | null = null, level = 0): OutlineLocation | null {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.id === itemId) {
      return { parentId, level, index };
    }
    if (item.children?.length) {
      const child = findOutlineLocation(item.children, itemId, item.id, level + 1);
      if (child) return child;
    }
  }
  return null;
}

function reorderSiblingItems(items: OutlineItem[], draggedId: string, targetId: string, position: 'before' | 'after') {
  const draggedIndex = items.findIndex((item) => item.id === draggedId);
  const targetIndex = items.findIndex((item) => item.id === targetId);
  if (draggedIndex < 0 || targetIndex < 0 || draggedIndex === targetIndex) {
    return items;
  }

  const next = [...items];
  const [dragged] = next.splice(draggedIndex, 1);
  const adjustedTargetIndex = next.findIndex((item) => item.id === targetId);
  const insertIndex = position === 'before' ? adjustedTargetIndex : adjustedTargetIndex + 1;
  next.splice(insertIndex, 0, dragged);
  return next;
}

function reorderOutlineSiblings(items: OutlineItem[], parentId: string | null, draggedId: string, targetId: string, position: 'before' | 'after'): OutlineItem[] {
  if (parentId === null) {
    return reorderSiblingItems(items, draggedId, targetId, position);
  }

  return items.map((item) => {
    if (item.id === parentId) {
      return {
        ...item,
        children: reorderSiblingItems(item.children || [], draggedId, targetId, position),
      };
    }
    return item.children?.length
      ? { ...item, children: reorderOutlineSiblings(item.children, parentId, draggedId, targetId, position) }
      : item;
  });
}

function updateOutlineItem(items: OutlineItem[], itemId: string, updater: (item: OutlineItem) => OutlineItem): OutlineItem[] {
  return items.map((item) => {
    if (item.id === itemId) {
      return updater(item);
    }

    return {
      ...item,
      children: item.children ? updateOutlineItem(item.children, itemId, updater) : undefined,
    };
  });
}

function deleteOutlineItem(items: OutlineItem[], itemId: string): OutlineItem[] {
  return items.flatMap((item) => {
    if (item.id === itemId) {
      return [];
    }

    return [{
      ...item,
      children: item.children ? deleteOutlineItem(item.children, itemId) : undefined,
    }];
  });
}

function findOutlineItem(items: OutlineItem[], itemId: string): OutlineItem | null {
  for (const item of items) {
    if (item.id === itemId) {
      return item;
    }
    const child = item.children ? findOutlineItem(item.children, itemId) : null;
    if (child) {
      return child;
    }
  }
  return null;
}

function getInitialExpandedKnowledgeFolders(index: KnowledgeBaseIndex) {
  const firstAvailableFolder = index.folders.find((folder) => (
    index.documents.some((document) => document.folder_id === folder.id && document.status === 'success')
  ));
  return new Set(firstAvailableFolder ? [firstAvailableFolder.id] : []);
}

function includesKeyword(value: string, keyword: string) {
  return value.toLowerCase().includes(keyword);
}

function OutlineEditPage({
  workflowKind,
  projectOverview,
  techRequirements,
  outlineMode,
  outlineExpansionMode,
  referenceKnowledgeDocumentIds,
  mirrorProcurementEnabled,
  outlineWordControlOptions,
  outlineData,
  task,
  classificationTask,
  bidTemplateExtractionTask,
  bidTemplateRuleTablesTask,
  bidTemplateAutoFillTask,
  businessTablesGenerationTask,
  outlineAdjustmentTask,
  contentTaskStatus,
  onOutlineConfigChange,
  onOutlineSaved,
  onSortGuardChange,
  onOutlineStatePatch,
}: OutlineEditPageProps) {
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [startingOutline, setStartingOutline] = useState(false);
  const [classificationStarting, setClassificationStarting] = useState(false);
  const [cancellingOutline, setCancellingOutline] = useState(false);
  const [progressCollapsed, setProgressCollapsed] = useState(false);
  const [generationDialogOpen, setGenerationDialogOpen] = useState(false);
  const [draftOutlineMode, setDraftOutlineMode] = useState<OutlineMode>(outlineMode);
  const [draftOutlineExpansionMode, setDraftOutlineExpansionMode] = useState<OutlineExpansionMode>(outlineExpansionMode);
  const [draftKnowledgeDocumentIds, setDraftKnowledgeDocumentIds] = useState<string[]>(referenceKnowledgeDocumentIds);
  const [draftMirrorProcurement, setDraftMirrorProcurement] = useState<boolean>(mirrorProcurementEnabled);
  const [draftOutlineWordControlOptions, setDraftOutlineWordControlOptions] = useState<OutlineWordControlOptions>(() => normalizeOutlineWordControlOptions(outlineWordControlOptions));
  const [developerMode, setDeveloperMode] = useState(false);
  const [draftForceOutlineAgentRepair, setDraftForceOutlineAgentRepair] = useState(false);
  const [knowledgeSearch, setKnowledgeSearch] = useState('');
  const [expandedKnowledgeFolderIds, setExpandedKnowledgeFolderIds] = useState<Set<string>>(new Set());
  const [knowledgeIndex, setKnowledgeIndex] = useState<KnowledgeBaseIndex>(emptyKnowledgeIndex);
  const [loadingKnowledge, setLoadingKnowledge] = useState(false);
  const [localStartAt, setLocalStartAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [sorting, setSorting] = useState(false);
  const [draftOutlineData, setDraftOutlineData] = useState<OutlineData | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormatConfig>(DEFAULT_EXPORT_FORMAT);
  const [sortDirty, setSortDirty] = useState(false);
  const [savingSort, setSavingSort] = useState(false);
  const [draggingItemId, setDraggingItemId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTargetState | null>(null);
  const [coverageDialogOpen, setCoverageDialogOpen] = useState(false);
  const [activeCoverageIndex, setActiveCoverageIndex] = useState<number | null>(null);
  const [bidTemplateMeta, setBidTemplateMeta] = useState<BidTemplateMetaInfo | null>(null);
  const [bidTemplateBusy, setBidTemplateBusy] = useState(false);
  const [bidTemplateFields, setBidTemplateFields] = useState<BidTemplateFieldDefinition[]>([]);
  const [bidTemplateValues, setBidTemplateValues] = useState<Record<string, unknown> | null>(null);
  const [bidTemplateRuleTables, setBidTemplateRuleTables] = useState<BidTemplateRuleTableFill[]>([]);
  const [bidTemplateHasFilled, setBidTemplateHasFilled] = useState(false);
  const [bidTemplateFieldsOpen, setBidTemplateFieldsOpen] = useState(false);
  const [bidTemplateSourceDialogOpen, setBidTemplateSourceDialogOpen] = useState(false);
  const [bidTemplateFieldsSaving, setBidTemplateFieldsSaving] = useState(false);
  const [bidTemplateTenderSources, setBidTemplateTenderSources] = useState<BidTemplateTenderSource[]>([]);
  const [businessTablesBusy, setBusinessTablesBusy] = useState(false);
  const [outlineAdjustmentOpen, setOutlineAdjustmentOpen] = useState(false);
  const logListRef = useRef<HTMLDivElement | null>(null);
  const sortIdMapRef = useRef<Record<string, string>>({});
  const { showToast } = useToast();
  const { confirmAsync: confirmOutlineAction, dialogElement: outlineConfirmDialog } = useConfirmAction();
  const activeOutlineData = sorting ? draftOutlineData : outlineData;
  const businessTableLeaves = useMemo(
    () => collectBusinessTableLeaves(activeOutlineData?.outline),
    [activeOutlineData],
  );
  const unclassifiedLeafCount = useMemo(
    () => collectUnclassifiedLeafCount(outlineData?.outline),
    [outlineData],
  );
  const ambiguousBidTemplateChapters = useMemo(
    () => (bidTemplateMeta?.chapters || []).filter((chapter) => chapter.id && (chapter.source_candidates?.length || 0) > 1),
    [bidTemplateMeta],
  );
  const businessTableLeafCount = businessTableLeaves.length;
  const bidTemplateExtractionRunning = bidTemplateExtractionTask?.status === 'running';
  const bidTemplateRuleTablesRunning = bidTemplateRuleTablesTask?.status === 'running';
  const bidTemplateAutoFillRunning = bidTemplateAutoFillTask?.status === 'running';
  const businessTablesRunning = businessTablesGenerationTask?.status === 'running';
  const outlineAdjustmentRunning = outlineAdjustmentTask?.status === 'running';
  const activeSideTask = [
    { label: '商务模板抽取', task: bidTemplateExtractionTask },
    { label: '规则表编制', task: bidTemplateRuleTablesTask },
    { label: 'AI 预填字段', task: bidTemplateAutoFillTask },
    { label: '商务表格生成', task: businessTablesGenerationTask },
    { label: '目录 AI 调整', task: outlineAdjustmentTask },
  ].find((item) => item.task?.status === 'running') || null;
  const sideTaskRunning = Boolean(activeSideTask);
  const bidTemplateActionBusy = Boolean(
    bidTemplateBusy
    || bidTemplateExtractionRunning
    || bidTemplateRuleTablesRunning
    || bidTemplateAutoFillRunning
    || businessTablesRunning
    || outlineAdjustmentRunning,
  );
  const selectedItem = activeOutlineData && selectedItemId ? findOutlineItem(activeOutlineData.outline, selectedItemId) : null;
  const proposalCoverage = task?.stats?.proposalStructureCoverage || null;
  const agentV2Text = describeAgentV2State(task?.stats?.agent_v2);
  const coverageByNodeId = useMemo(() => collectCoverageByNodeId(proposalCoverage), [proposalCoverage]);
  const activeCoverageItem = useMemo(
    () => proposalCoverage?.items?.find((item) => item.index === activeCoverageIndex) || null,
    [proposalCoverage, activeCoverageIndex],
  );
  const selectedCoverageItems = selectedItem ? coverageByNodeId.get(selectedItem.id) || [] : [];
  const taskRunning = task?.status === 'running';
  const taskFailed = task?.status === 'error';
  const generating = startingOutline || taskRunning;
  const classificationRunning = classificationStarting || classificationTask?.status === 'running';
  const classificationFailed = !classificationRunning && classificationTask?.status === 'error';
  const isExpansionWorkflow = workflowKind === 'existing-plan-expansion';
  const knowledgePickingDisabled = generating;
  const contentMutationLocked = contentTaskStatus === 'running' || contentTaskStatus === 'pausing' || contentTaskStatus === 'paused';
  const outlineMutationLocked = generating || classificationRunning || contentMutationLocked || savingSort || sideTaskRunning;
  const progressLogs = task?.logs || [];
  const latestLog = progressLogs[progressLogs.length - 1];
  const progress = generating
    ? Math.max(5, Math.min(99, task?.progress || 5))
    : taskFailed
      ? Math.max(0, Math.min(99, task?.progress || 0))
      : outlineData || task?.status === 'success'
        ? 100
        : 0;
  const statusText = generating ? '运行中' : taskFailed ? '失败' : outlineData ? '已完成' : '未开始';
  const aiStatusTitle = generating ? 'AI 正在工作' : taskFailed ? '生成失败' : outlineData ? '目录已生成' : '等待生成';
  const statusMessage = taskFailed ? task?.error || latestLog || '目录生成失败，请查看开发者日志。' : latestLog || '点击生成目录后，这里会显示目录生成、审核和修正过程。';
  const startedAt = task?.started_at ? Date.parse(task.started_at) : NaN;
  const updatedAt = task?.updated_at ? Date.parse(task.updated_at) : NaN;
  const effectiveStartedAt = Number.isFinite(startedAt) ? startedAt : localStartAt;
  const elapsedText = generating && effectiveStartedAt ? `已运行 ${formatDuration(nowTick - effectiveStartedAt)}` : '';
  const staleText = generating && Number.isFinite(updatedAt) ? `最近更新 ${Math.floor(Math.max(0, nowTick - updatedAt) / 1000)} 秒前` : '';

  const focusCoverageItem = (item: ProposalStructureCoverageItem) => {
    setActiveCoverageIndex(item.index);
    const primaryMatch = item.matches?.[0];
    if (!primaryMatch?.node_id || !activeOutlineData?.outline?.length) {
      return;
    }
    const ancestorIds = findOutlineAncestorIds(activeOutlineData.outline, primaryMatch.node_id) || [];
    setExpandedItems((prev) => new Set([...prev, ...ancestorIds]));
    setSelectedItemId(primaryMatch.node_id);
  };

  const exportCoverageDetail = () => {
    if (!proposalCoverage) return;
    const blob = new Blob([JSON.stringify(proposalCoverage, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `响应方案覆盖矩阵-${proposalCoverage.source_title || 'STEP03'}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    let cancelled = false;
    window.yibiao?.config.load().then((cfg) => {
      if (cancelled) return;
      setDeveloperMode(Boolean(cfg?.developer_mode));
      if (!cfg?.developer_mode) {
        setDraftForceOutlineAgentRepair(false);
      }
      if (cfg?.export_format) {
        setExportFormat(cfg.export_format);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (activeOutlineData?.outline?.length) {
      const validIds = collectOutlineIds(activeOutlineData.outline);
      setExpandedItems((prev) => {
        const next = new Set([...prev].filter((id) => validIds.has(id)));
        return next.size || sorting ? next : collectRootIds(activeOutlineData.outline);
      });
      setSelectedItemId((prev) => (prev && validIds.has(prev) ? prev : activeOutlineData.outline[0]?.id || null));
      return;
    }

    setExpandedItems(new Set());
    setSelectedItemId(null);
  }, [activeOutlineData]);

  useEffect(() => {
    if (task?.status) {
      setStartingOutline(false);
      if (task.status !== 'running') {
        setLocalStartAt(null);
      }
    }
  }, [task?.status]);

  useEffect(() => {
    if (classificationTask?.status) {
      setClassificationStarting(false);
    }
  }, [classificationTask?.status]);

  useEffect(() => {
    if (!generating) {
      return;
    }

    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [generating]);

  useEffect(() => {
    if (logListRef.current) {
      logListRef.current.scrollTop = logListRef.current.scrollHeight;
    }
  }, [progressLogs.length]);

  useEffect(() => {
    if (!generationDialogOpen) {
      return;
    }

    setDraftOutlineMode(outlineMode);
    setDraftOutlineExpansionMode(isExpansionWorkflow ? outlineExpansionMode : 'ai-complement');
    setDraftKnowledgeDocumentIds(referenceKnowledgeDocumentIds);
    setDraftMirrorProcurement(mirrorProcurementEnabled);
    setDraftOutlineWordControlOptions(normalizeOutlineWordControlOptions(outlineWordControlOptions));
    setDraftForceOutlineAgentRepair(false);
    setKnowledgeSearch('');
    void loadKnowledgeIndex();
  }, [generationDialogOpen, isExpansionWorkflow, outlineMode, outlineExpansionMode, referenceKnowledgeDocumentIds, mirrorProcurementEnabled, outlineWordControlOptions]);

  const loadKnowledgeIndex = async () => {
    try {
      setLoadingKnowledge(true);
      const data = await window.yibiao?.knowledgeBase.list();
      setKnowledgeIndex(data || emptyKnowledgeIndex);
      setExpandedKnowledgeFolderIds(getInitialExpandedKnowledgeFolders(data || emptyKnowledgeIndex));
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取知识库失败', 'error');
      setKnowledgeIndex(emptyKnowledgeIndex);
      setExpandedKnowledgeFolderIds(new Set());
    } finally {
      setLoadingKnowledge(false);
    }
  };

  const loadBidTemplateState = async () => {
    try {
      const state = await window.yibiao?.technicalPlan.getBidTemplate();
      setBidTemplateMeta(state?.meta || null);
      setBidTemplateFields(Array.isArray(state?.fields?.fields) ? state.fields.fields : []);
      setBidTemplateValues(state?.values || null);
      setBidTemplateRuleTables(Array.isArray(state?.ruleTables) ? state.ruleTables : []);
      setBidTemplateHasFilled(Boolean(state?.hasFilled));
      setBidTemplateTenderSources(Array.isArray(state?.tenderSources) ? state.tenderSources : []);
    } catch {
      setBidTemplateMeta(null);
      setBidTemplateFields([]);
      setBidTemplateValues(null);
      setBidTemplateRuleTables([]);
      setBidTemplateHasFilled(false);
      setBidTemplateTenderSources([]);
    }
  };

  const extractBidTemplate = async (sourceSelections?: Record<string, string>) => {
    if (bidTemplateBusy || bidTemplateExtractionRunning || generating || classificationRunning || sideTaskRunning) return;
    const startTask = window.yibiao?.tasks?.startBidTemplateExtraction;
    if (!startTask) {
      showToast('当前环境不支持商务模板抽取任务', 'error');
      return;
    }
    try {
      setBidTemplateBusy(true);
      const payload = sourceSelections && Object.keys(sourceSelections).length ? { sourceSelections } : {};
      const started = (await startTask(payload)) as BackgroundTaskState | undefined;
      if (!started?.task_id) throw new Error('任务启动响应缺少任务编号');
      onOutlineStatePatch?.({ bidTemplateExtractionTask: started });
      showToast(started.reused ? '商务模板抽取任务正在运行，已恢复进度显示' : '商务模板抽取任务已启动', 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动商务模板抽取任务失败', 'error');
    } finally {
      setBidTemplateBusy(false);
    }
  };

  // P1-7：为目录中新增/调整出来的待分类叶子补一次独立分类任务；
  // 完成后服务端会经 tasks SSE 推送新的 outlineData，本页随之刷新节点标签。
  const classifyUnclassifiedNodes = async () => {
    if (classificationRunning || generating || contentMutationLocked || sorting || unclassifiedLeafCount === 0) return;
    const startClassification = window.yibiao?.tasks?.startOutlineNodeClassification;
    if (!startClassification) {
      showToast('当前环境不支持目录节点分类任务', 'error');
      return;
    }
    setClassificationStarting(true);
    try {
      const started = await startClassification();
      const task = started as BackgroundTaskState | undefined;
      if (task?.task_id) {
        onOutlineStatePatch?.({ outlineNodeClassificationTask: task });
      }
      showToast(`已开始识别 ${unclassifiedLeafCount} 个待分类节点`, 'info');
    } catch (error) {
      setClassificationStarting(false);
      showToast(error instanceof Error ? error.message : '启动目录节点分类失败', 'error');
    }
  };

  const saveBidTemplateFields = async (values: Array<Record<string, unknown>>, ruleTables: BidTemplateRuleTableFill[] = []) => {
    if (bidTemplateFieldsSaving) return;
    try {
      setBidTemplateFieldsSaving(true);
      const result = await window.yibiao?.technicalPlan.saveBidTemplateFields(values, ruleTables);
      const checkWarnings = result?.warnings || [];
      showToast(
        `已回填 ${values.length} 个字段${ruleTables.length ? `、${ruleTables.length} 张规则表` : ''}${checkWarnings.length ? `；版式校验 ${checkWarnings.length} 条提示` : ''}，整本导出将使用填写后的商务模板`,
        checkWarnings.length ? 'info' : 'success',
      );
      setBidTemplateFieldsOpen(false);
      await loadBidTemplateState();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '商务模板字段回填失败', 'error');
    } finally {
      setBidTemplateFieldsSaving(false);
    }
  };

  const generateBidTemplateRuleTables = async () => {
    if (bidTemplateFieldsSaving || bidTemplateRuleTablesRunning || sideTaskRunning) return;
    const startTask = window.yibiao?.tasks?.startBidTemplateRuleTables;
    if (!startTask) {
      showToast('当前环境不支持规则表编制任务', 'error');
      return;
    }
    try {
      setBidTemplateFieldsSaving(true);
      const started = (await startTask({})) as BackgroundTaskState | undefined;
      if (!started?.task_id) throw new Error('任务启动响应缺少任务编号');
      onOutlineStatePatch?.({ bidTemplateRuleTablesTask: started });
      showToast('规则表编制任务已启动，可在弹窗内查看进度并取消', 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动规则表编制任务失败', 'error');
    } finally {
      setBidTemplateFieldsSaving(false);
    }
  };

  const autoFillBidTemplateFields = async () => {
    if (bidTemplateFieldsSaving || bidTemplateAutoFillRunning || sideTaskRunning) return;
    const startTask = window.yibiao?.tasks?.startBidTemplateAutoFill;
    if (!startTask) {
      showToast('当前环境不支持普通字段 AI 预填任务', 'error');
      return;
    }
    try {
      setBidTemplateFieldsSaving(true);
      const started = (await startTask({})) as BackgroundTaskState | undefined;
      if (!started?.task_id) throw new Error('任务启动响应缺少任务编号');
      onOutlineStatePatch?.({ bidTemplateAutoFillTask: started });
      showToast('普通字段 AI 预填任务已启动，完成后会显示逐项建议与待核对标记', 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动普通字段 AI 预填任务失败', 'error');
    } finally {
      setBidTemplateFieldsSaving(false);
    }
  };

  const cancelSideTask = async (type: string, reason: string) => {
    await window.yibiao?.tasks.cancelTask(type, reason);
    showToast('已请求取消任务，等待服务端停止', 'info');
  };

  const startOutlineAdjustment = async (requirement: string) => {
    if (outlineAdjustmentRunning) return;
    if (!outlineData?.outline?.length) throw new Error('当前没有可调整的目录，请先完成目录生成');
    const started = (await window.yibiao?.tasks.startOutlineAdjustment({ requirement })) as BackgroundTaskState | undefined;
    if (!started?.task_id) throw new Error('任务启动响应缺少任务编号');
    onOutlineStatePatch?.({ outlineAdjustmentTask: started });
  };

  useEffect(() => {
    void loadBidTemplateState();
  }, [outlineData]);

  const sideTaskPreviousRef = useRef<Record<string, string>>({});
  useEffect(() => {
    const entries: Array<[string, string, BackgroundTaskState | undefined]> = [
      ['extraction', '商务模板抽取', bidTemplateExtractionTask],
      ['ruleTables', '规则表编制', bidTemplateRuleTablesTask],
      ['autoFill', '普通字段 AI 预填', bidTemplateAutoFillTask],
      ['business', '商务表格生成', businessTablesGenerationTask],
      ['outlineAdjust', '目录 AI 调整', outlineAdjustmentTask],
    ];
    let reloadBidTemplate = false;
    for (const [key, label, task] of entries) {
      if (!task?.task_id) continue;
      const signature = `${task.task_id}:${task.status}`;
      const previous = sideTaskPreviousRef.current[key];
      sideTaskPreviousRef.current[key] = signature;
      if (!previous) continue;
      const [previousId, previousStatus] = previous.split(':');
      if (previousId !== task.task_id || previousStatus !== 'running') continue;
      if (task.status === 'success') {
        if (key === 'extraction' || key === 'ruleTables') reloadBidTemplate = true;
        let message = task.logs?.[task.logs.length - 1] || `${label}完成`;
        if (key === 'business') {
          const generated = task.stats?.generated?.length || 0;
          const warnings = task.stats?.warnings || [];
          message = `商务表格已生成：${generated} 节${warnings.length ? `，${warnings.length} 节失败（${warnings[0] || ''}）` : ''}`;
        } else if (key === 'autoFill') {
          const summary = task.stats?.summary;
          if (summary) {
            message = `普通字段预填完成：${summary.suggested} 项可回填，${summary.blank} 项留空，${summary.needsReview} 项待人工核对`;
          }
        } else if (key === 'outlineAdjust') {
          message = task.stats?.adjustment?.summary || message;
        }
        showToast(message, key === 'business' && (task.stats?.warnings?.length || 0) > 0 ? 'info' : 'success');
      } else if (task.status === 'error') {
        showToast(`${label}失败：${task.error || task.logs?.[task.logs.length - 1] || '请查看任务日志'}`, 'error');
      }
    }
    if (reloadBidTemplate) void loadBidTemplateState();
  }, [bidTemplateExtractionTask, bidTemplateRuleTablesTask, bidTemplateAutoFillTask, businessTablesGenerationTask, outlineAdjustmentTask]);

  const generateBusinessTables = async () => {
    if (businessTablesBusy || businessTablesRunning || generating || classificationRunning || contentMutationLocked || sideTaskRunning) return;
    if (!businessTableLeaves.length) {
      showToast('当前目录没有可自动生成的商务表格章节（规则和页码 / 开标一览表 / 已标价工程量清单）', 'info');
      return;
    }
    const filledCount = businessTableLeaves.filter((item) => item.content?.trim()).length;
    if (filledCount > 0) {
      const ok = await confirmOutlineAction({
        title: '确认重新生成商务表格',
        description: `当前有 ${filledCount} 节商务表格已有正文，重新生成将覆盖这些章节的内容，是否继续？`,
        confirmText: '重新生成',
        cancelText: '取消',
      });
      if (!ok) return;
    }
    const startTask = window.yibiao?.tasks?.startBusinessTablesGeneration;
    if (!startTask) {
      showToast('当前环境不支持商务表格生成任务', 'error');
      return;
    }
    try {
      setBusinessTablesBusy(true);
      const started = (await startTask({})) as BackgroundTaskState | undefined;
      if (!started?.task_id) throw new Error('任务启动响应缺少任务编号');
      onOutlineStatePatch?.({ businessTablesGenerationTask: started });
      showToast('商务表格生成任务已启动，完成后会自动刷新目录正文', 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动商务表格生成任务失败', 'error');
    } finally {
      setBusinessTablesBusy(false);
    }
  };

  const openGenerationDialog = () => {
    if (sorting) {
      showToast('请先保存当前目录排序', 'info');
      return;
    }
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      showToast(lockMessage, 'info');
      return;
    }
    if (!projectOverview || !techRequirements) {
      showToast('请先完成招标文件解析', 'info');
      return;
    }

    setDraftOutlineMode(outlineMode);
    setDraftOutlineExpansionMode(isExpansionWorkflow ? outlineExpansionMode : 'ai-complement');
    setDraftKnowledgeDocumentIds(referenceKnowledgeDocumentIds);
    setDraftMirrorProcurement(mirrorProcurementEnabled);
    setDraftOutlineWordControlOptions(normalizeOutlineWordControlOptions(outlineWordControlOptions));
    setKnowledgeSearch('');
    setGenerationDialogOpen(true);
  };

  const cancelOutlineGeneration = async () => {
    if (cancellingOutline) return;
    try {
      setCancellingOutline(true);
      await window.yibiao?.tasks.cancelTask('outline-generation', '用户取消目录生成任务');
      showToast('已请求取消目录生成任务', 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '取消目录生成失败', 'error');
    } finally {
      setCancellingOutline(false);
    }
  };

  const saveOutlineConfig = () => {
    onOutlineConfigChange({
      referenceKnowledgeDocumentIds: draftKnowledgeDocumentIds,
      outlineMode: draftOutlineMode,
      outlineExpansionMode: isExpansionWorkflow ? draftOutlineExpansionMode : 'ai-complement',
      mirrorProcurementEnabled: draftMirrorProcurement,
      outlineWordControlOptions: draftOutlineWordControlOptions,
    });
    setGenerationDialogOpen(false);
    showToast('目录生成配置已保存', 'success');
  };

  const generateOutline = async () => {
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      throw new Error(lockMessage);
    }
    if (!projectOverview || !techRequirements) {
      showToast('请先完成招标文件解析', 'info');
      return;
    }

    if (outlineData?.outline?.length) {
      const ok = await confirmOutlineAction({
        title: '确认重新生成目录',
        description: '重新生成将清除当前目录及全部正文内容，并根据新配置重新生成。此操作不可撤销，是否继续？',
        confirmText: '重新生成',
      });
      if (!ok) {
        return;
      }
    }

    try {
      const startedNow = Date.now();
      setStartingOutline(true);
      setLocalStartAt(startedNow);
      setNowTick(startedNow);
      const nextOutlineExpansionMode = isExpansionWorkflow ? draftOutlineExpansionMode : 'ai-complement';
      onOutlineConfigChange({
        referenceKnowledgeDocumentIds: draftKnowledgeDocumentIds,
        outlineMode: draftOutlineMode,
        outlineExpansionMode: nextOutlineExpansionMode,
        mirrorProcurementEnabled: draftMirrorProcurement,
        outlineWordControlOptions: draftOutlineWordControlOptions,
      });
      setGenerationDialogOpen(false);
      const outlineGenerationVersion = outlineGenerationVersionForWorkflow(workflowKind);
      await window.yibiao?.tasks.startOutlineGeneration({
        reference_knowledge_document_ids: draftKnowledgeDocumentIds,
        outline_mode: draftOutlineMode,
        outline_expansion_mode: nextOutlineExpansionMode,
        mirror_procurement: draftMirrorProcurement,
        outline_word_control_options: draftOutlineWordControlOptions,
        debug_force_outline_agent_repair: developerMode && draftForceOutlineAgentRepair,
        ...(outlineGenerationVersion ? { outline_generation_version: outlineGenerationVersion } : {}),
      });
      showToast('目录生成任务已在后台启动', 'success');
    } catch (error) {
      setStartingOutline(false);
      setLocalStartAt(null);
      showToast(error instanceof Error ? error.message : '启动目录生成任务失败', 'error');
    }
  };

  const toggleDraftKnowledgeDocument = (document: KnowledgeDocument) => {
    if (document.status !== 'success' || knowledgePickingDisabled) {
      return;
    }

    setDraftKnowledgeDocumentIds((prev) => (
      prev.includes(document.id)
        ? prev.filter((id) => id !== document.id)
        : [...prev, document.id]
    ));
  };

  const toggleKnowledgeFolder = (folderId: string) => {
    setExpandedKnowledgeFolderIds((prev) => (prev.has(folderId) ? new Set() : new Set([folderId])));
  };

  const selectFolderDocuments = (documents: KnowledgeDocument[]) => {
    if (knowledgePickingDisabled) {
      return;
    }
    const ids = documents.filter((document) => document.status === 'success').map((document) => document.id);
    setDraftKnowledgeDocumentIds((prev) => [...prev, ...ids.filter((id) => !prev.includes(id))]);
  };

  const clearFolderDocuments = (documents: KnowledgeDocument[]) => {
    if (knowledgePickingDisabled) {
      return;
    }
    const ids = new Set(documents.map((document) => document.id));
    setDraftKnowledgeDocumentIds((prev) => prev.filter((id) => !ids.has(id)));
  };

  const removeDraftKnowledgeDocument = (documentId: string) => {
    if (knowledgePickingDisabled) {
      return;
    }
    setDraftKnowledgeDocumentIds((prev) => prev.filter((id) => id !== documentId));
  };

  const clearDraftKnowledgeDocuments = () => {
    if (knowledgePickingDisabled) {
      return;
    }
    setDraftKnowledgeDocumentIds([]);
  };

  const getMutationLockMessage = () => {
    if (generating) return '目录生成任务正在运行，当前目录暂不可编辑';
    if (classificationRunning) return '目录节点分类任务正在运行，请等待完成后再调整目录';
    if (contentMutationLocked) return '正文生成任务正在运行或暂停中，请结束后再调整目录';
    if (activeSideTask) return `${activeSideTask.label}任务正在运行，请等待完成或取消后再调整目录`;
    return '';
  };

  const saveOutlineChange = async (outline: OutlineItem[], reason: SaveOutlineRequest['reason'], affectedNodeIds: string[] = []) => {
    if (!outlineData) {
      return;
    }
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      showToast(lockMessage, 'info');
      return;
    }

    const renumbered = renumberOutlineItemsWithIdMap(outline);
    await onOutlineSaved({
      outlineData: { ...outlineData, outline: renumbered.outline },
      reason,
      idMap: renumbered.idMap,
      affectedNodeIds,
    });
  };

  const startEditing = (item: OutlineItem) => {
    if (sorting || outlineMutationLocked) {
      return;
    }
    setSelectedItemId(item.id);
    setEditingItemId(item.id);
    setEditTitle(item.title);
    setEditDescription(item.description);
  };

  const saveEditing = async () => {
    if (!outlineData || !editingItemId || sorting || outlineMutationLocked) {
      return;
    }

    const existingItem = findOutlineItem(outlineData.outline, editingItemId);
    if (existingItem?.content?.trim()) {
      const ok = await confirmOutlineAction({
        title: '确认修改目录项',
        description: '修改后该章节正文将被清除，需在正文生成环节重新生成。其他章节不受影响。',
        confirmText: '确认修改',
      });
      if (!ok) {
        return;
      }
    }

    try {
      await saveOutlineChange(updateOutlineItem(outlineData.outline, editingItemId, (item) => ({
        ...item,
        title: editTitle.trim() || item.title,
        description: editDescription.trim(),
      })), 'edit', [editingItemId]);
      setEditingItemId(null);
      showToast('目录项已更新，相关正文已清空', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存目录项失败', 'error');
    }
  };

  const addRootItem = async () => {
    if (!outlineData || sorting || outlineMutationLocked) {
      return;
    }

    const newItem: OutlineItem = {
      id: `${outlineData.outline.length + 1}`,
      title: '新目录项',
      description: '请编辑描述',
    };
    try {
      await saveOutlineChange([...outlineData.outline, newItem], 'add-root');
      setSelectedItemId(newItem.id);
      setEditingItemId(newItem.id);
      setEditTitle(newItem.title);
      setEditDescription(newItem.description);
      showToast('一级目录已添加', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '添加一级目录失败', 'error');
    }
  };

  const addChildItem = async (parentId: string) => {
    if (!outlineData || sorting || outlineMutationLocked) {
      return;
    }

    const parent = findOutlineItem(outlineData.outline, parentId);
    const nextIndex = (parent?.children?.length || 0) + 1;
    const newItem: OutlineItem = {
      id: `${parentId}.${nextIndex}`,
      title: '新目录项',
      description: '请编辑描述',
    };

    try {
      await saveOutlineChange(updateOutlineItem(outlineData.outline, parentId, (item) => ({
        ...item,
        children: [...(item.children || []), newItem],
      })), 'add-child', [parentId]);
      setExpandedItems((prev) => new Set(prev).add(parentId));
      setSelectedItemId(newItem.id);
      setEditingItemId(newItem.id);
      setEditTitle(newItem.title);
      setEditDescription(newItem.description);
      showToast('子目录已添加，父目录正文已清空', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '添加子目录失败', 'error');
    }
  };

  const removeItem = async (itemId: string) => {
    if (!outlineData || sorting || outlineMutationLocked) {
      return;
    }
    const removedItem = findOutlineItem(outlineData.outline, itemId);
    const removedIds = removedItem ? [...collectOutlineIds([removedItem])] : [itemId];
    if (removedItem && subtreeHasContent(removedItem)) {
      const ok = await confirmOutlineAction({
        title: '确认删除目录项',
        description: '删除将移除该章节及其全部子项与正文内容，且不可恢复。是否继续？',
        confirmText: '确认删除',
      });
      if (!ok) {
        return;
      }
    }
    try {
      const nextOutline = deleteOutlineItem(outlineData.outline, itemId);
      if (!nextOutline.length) {
        showToast('至少保留一个目录项', 'info');
        return;
      }
      await saveOutlineChange(nextOutline, 'delete', removedIds);
      setSelectedItemId(null);
      showToast('目录项已删除', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除目录项失败', 'error');
    }
  };

  const toggleExpanded = (itemId: string) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  };

  const expandAllItems = () => {
    if (activeOutlineData?.outline?.length) {
      setExpandedItems(collectOutlineIds(activeOutlineData.outline));
    }
  };

  const collapseAllItems = () => {
    setExpandedItems(new Set());
  };

  const startSorting = () => {
    if (!outlineData?.outline?.length) {
      return;
    }
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      showToast(lockMessage, 'info');
      return;
    }

    setDraftOutlineData(outlineData);
    sortIdMapRef.current = createIdentityIdMap(outlineData.outline);
    setSorting(true);
    setSortDirty(false);
    setEditingItemId(null);
    setDraggingItemId(null);
    setDropTarget(null);
    showToast('仅支持同级目录排序；拖动只在前端调整，点击保存排序后才会写入数据库。', 'info');
  };

  const discardSorting = () => {
    setSorting(false);
    setDraftOutlineData(null);
    setSortDirty(false);
    setSavingSort(false);
    setDraggingItemId(null);
    setDropTarget(null);
    sortIdMapRef.current = {};
  };

  const saveSorting = async () => {
    if (!draftOutlineData?.outline?.length) {
      discardSorting();
      return;
    }
    if (!sortDirty) {
      discardSorting();
      return;
    }
    const lockMessage = getMutationLockMessage();
    if (lockMessage) {
      throw new Error(lockMessage);
    }

    setSavingSort(true);
    try {
      await onOutlineSaved({
        outlineData: draftOutlineData,
        reason: 'sort',
        idMap: sortIdMapRef.current,
      });
      discardSorting();
      showToast('目录排序已保存', 'success');
    } finally {
      setSavingSort(false);
    }
  };

  useEffect(() => {
    if (!onSortGuardChange) return;
    onSortGuardChange({
      hasUnsavedSort: () => sorting && sortDirty,
      saveSort: saveSorting,
      discardSort: discardSorting,
    });
    return () => onSortGuardChange(null);
  }, [onSortGuardChange, sorting, sortDirty, draftOutlineData]);

  const getDropPosition = (event: DragEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  const canDropOnTarget = (draggedId: string, targetId: string) => {
    if (!activeOutlineData?.outline?.length || draggedId === targetId) return false;
    const dragged = findOutlineLocation(activeOutlineData.outline, draggedId);
    const target = findOutlineLocation(activeOutlineData.outline, targetId);
    return Boolean(dragged && target && dragged.parentId === target.parentId && dragged.level === target.level);
  };

  const handleDragStart = (event: DragEvent<HTMLDivElement>, item: OutlineItem) => {
    if (!sorting) {
      return;
    }
    setDraggingItemId(item.id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.id);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>, item: OutlineItem) => {
    if (!sorting || !draggingItemId) {
      return;
    }
    event.preventDefault();
    const valid = canDropOnTarget(draggingItemId, item.id);
    event.dataTransfer.dropEffect = valid ? 'move' : 'none';
    setDropTarget({ itemId: item.id, position: getDropPosition(event), valid });
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>, item: OutlineItem) => {
    event.preventDefault();
    if (!sorting || !draftOutlineData?.outline?.length || !draggingItemId) {
      return;
    }

    const valid = canDropOnTarget(draggingItemId, item.id);
    if (!valid) {
      setDraggingItemId(null);
      setDropTarget(null);
      showToast('只能同级目录排序', 'info');
      return;
    }

    const sourceLocation = findOutlineLocation(draftOutlineData.outline, draggingItemId);
    if (!sourceLocation) {
      setDraggingItemId(null);
      setDropTarget(null);
      return;
    }

    const position = dropTarget?.itemId === item.id ? dropTarget.position : getDropPosition(event);
    const reordered = reorderOutlineSiblings(draftOutlineData.outline, sourceLocation.parentId, draggingItemId, item.id, position);
    const renumbered = renumberOutlineItemsWithIdMap(reordered);
    sortIdMapRef.current = composeIdMap(sortIdMapRef.current, renumbered.idMap);
    setDraftOutlineData({ ...draftOutlineData, outline: renumbered.outline });
    setExpandedItems((prev) => new Set([...prev].map((id) => renumbered.idMap[id] || id)));
    setSelectedItemId((prev) => (prev ? renumbered.idMap[prev] || prev : prev));
    setSortDirty(true);
    setDraggingItemId(null);
    setDropTarget(null);
  };

  const handleDragEnd = () => {
    setDraggingItemId(null);
    setDropTarget(null);
  };

  const renderItem = (item: OutlineItem, level = 0) => {
    const hasChildren = Boolean(item.children?.length);
    const isExpanded = expandedItems.has(item.id);
    const isActive = selectedItemId === item.id;
    const nodeCoverageItems = coverageByNodeId.get(item.id) || [];
    const isCoverageHighlighted = isCoverageItemMatchedToNode(activeCoverageItem, item.id);
    const isDragging = draggingItemId === item.id;
    const isDropTarget = dropTarget?.itemId === item.id;
    const dropClass = isDropTarget && dropTarget && dropTarget.valid
      ? dropTarget.position === 'before'
        ? OUTLINE_DROP_BEFORE
        : OUTLINE_DROP_AFTER
      : '';
    const itemStateClass = isDropTarget && dropTarget && !dropTarget.valid
      ? 'border-[var(--status-danger)]/30 bg-[var(--status-danger-bg)]'
      : isCoverageHighlighted
        ? 'border-brand/30 bg-surface shadow-sm'
        : isActive
          ? 'border-brand-subtle bg-surface shadow-sm'
          : 'border-transparent bg-transparent';

    return (
      <div className="ml-[calc(var(--outline-level)*12px)]" key={item.id} style={{ '--outline-level': level } as CSSProperties}>
        <div
          className={`${OUTLINE_TREE_ITEM_BASE} ${sorting ? 'cursor-grab grid-cols-[20px_26px_minmax(0,1fr)]' : 'grid-cols-[26px_minmax(0,1fr)]'} ${isDragging ? 'opacity-[0.42]' : ''} ${itemStateClass} ${dropClass}`}
          draggable={sorting}
          onDragStart={(event) => handleDragStart(event, item)}
          onDragOver={(event) => handleDragOver(event, item)}
          onDrop={(event) => handleDrop(event, item)}
          onDragEnd={handleDragEnd}
        >
          {sorting && <span className={OUTLINE_DRAG_HANDLE} aria-hidden="true">⋮⋮</span>}
          <button
            type="button"
            className={`${OUTLINE_TREE_TOGGLE} ${hasChildren ? 'border-brand-subtle bg-brand-subtle text-brand' : 'border-transparent bg-surface-subtle text-ink-secondary'} ${isExpanded ? 'rotate-90' : ''}`}
            onClick={() => hasChildren && toggleExpanded(item.id)}
            disabled={!hasChildren}
            aria-label={hasChildren ? `${isExpanded ? '折叠' : '展开'} ${item.title}` : `${item.title} 无子目录`}
          >
            {hasChildren ? '›' : '•'}
          </button>
          <button
            type="button"
            className={OUTLINE_TREE_CONTENT}
            onClick={() => setSelectedItemId(item.id)}
            onDoubleClick={() => hasChildren && toggleExpanded(item.id)}
          >
            <strong className="min-w-0 flex-auto overflow-hidden text-ellipsis whitespace-nowrap text-[13px] leading-[1.35] text-ink">
              {formatOutlineTitle(item.id, item.title, exportFormat.headings[Math.min(item.id.split('.').length - 1, 5)])}
            </strong>
            {(item.contentMode || (item as { content_mode?: string }).content_mode) === 'unclassified' && (
              <Badge tone="warning">待分类</Badge>
            )}
            {nodeCoverageItems.length > 0 && (
              <span className="inline-flex max-w-[118px] flex-none flex-wrap justify-end gap-1" aria-label="响应方案覆盖要求">
                {nodeCoverageItems.slice(0, 2).map((coverageItem) => (
                  <span
                    className={`${COVERAGE_BADGE} ${COVERAGE_BADGE_TONE[coverageItem.status]}`}
                    key={`${item.id}-${coverageItem.index}`}
                    title={`${getCoverageStatusLabel(coverageItem.status)}：${coverageItem.requirement}`}
                  >
                    响应{coverageItem.index}{coverageItem.status === 'repaired' ? '·修复' : ''}
                  </span>
                ))}
                {nodeCoverageItems.length > 2 && <span className={`${COVERAGE_BADGE} bg-line/60 text-ink-secondary`}>+{nodeCoverageItems.length - 2}</span>}
              </span>
            )}
          </button>
        </div>
        {hasChildren && isExpanded && item.children?.map((child) => renderItem(child, level + 1))}
      </div>
    );
  };

  const renderOutlineModePicker = () => {
    return (
      <section className={OUTLINE_CONFIG_SECTION}>
        <div className={OUTLINE_CONFIG_HEAD}>
          <strong className="text-[15px] text-ink">成册模式</strong>
          <span className="text-[13px] text-ink-muted">{outlineModeLabels[draftOutlineMode]}</span>
        </div>
        <div className={OUTLINE_EXPANSION_SWITCH}>
          {outlineModeOptions.map((option) => {
            const selected = draftOutlineMode === option.value;
            return (
              <button
                type="button"
                className={`${OUTLINE_EXPANSION_OPTION} ${selected ? 'border-brand/30 bg-brand-subtle' : 'border-line bg-surface-subtle'}`}
                key={option.value}
                onClick={() => setDraftOutlineMode(option.value)}
                disabled={generating}
                aria-pressed={selected}
              >
                <strong className={selected ? 'text-sm text-brand' : 'text-sm text-ink'}>{option.title}</strong>
                <span className="text-xs leading-[1.6]">{option.description}</span>
              </button>
            );
          })}
        </div>
      </section>
    );
  };

  const renderOutlineExpansionModePicker = () => {
    if (!isExpansionWorkflow) {
      return null;
    }

    return (
      <section className={OUTLINE_CONFIG_SECTION}>
        <div className={OUTLINE_CONFIG_HEAD}>
          <strong className="text-[15px] text-ink">原方案目录使用方式</strong>
          <span className="text-[13px] text-ink-muted">{outlineExpansionModeLabels[draftOutlineExpansionMode]}</span>
        </div>
        <div className={OUTLINE_EXPANSION_SWITCH}>
          {outlineExpansionModeOptions.map((option) => {
            const selected = draftOutlineExpansionMode === option.value;
            return (
              <button
                type="button"
                className={`${OUTLINE_EXPANSION_OPTION} ${selected ? 'border-brand/30 bg-brand-subtle' : 'border-line bg-surface-subtle'}`}
                key={option.value}
                onClick={() => setDraftOutlineExpansionMode(option.value)}
                disabled={generating}
                aria-pressed={selected}
              >
                <strong className={selected ? 'text-sm text-brand' : 'text-sm text-ink'}>{option.title}</strong>
                <span className="text-xs leading-[1.6]">{option.description}</span>
              </button>
            );
          })}
        </div>
      </section>
    );
  };

  const renderKnowledgePicker = () => {
    if (loadingKnowledge) {
      return <div className={OUTLINE_KNOWLEDGE_EMPTY}>正在读取知识库...</div>;
    }

    const keyword = knowledgeSearch.trim().toLowerCase();
    const availableDocuments = knowledgeIndex.documents.filter((document) => document.status === 'success');
    const selectedDocuments = draftKnowledgeDocumentIds
      .map((documentId) => knowledgeIndex.documents.find((document) => document.id === documentId))
      .filter((document): document is KnowledgeDocument => Boolean(document));
    const visibleFolders = knowledgeIndex.folders.flatMap((folder) => {
      const folderDocuments = availableDocuments.filter((document) => document.folder_id === folder.id);
      const folderMatched = keyword ? includesKeyword(folder.name, keyword) : false;
      const documents = keyword
        ? folderDocuments.filter((document) => folderMatched || includesKeyword(document.file_name, keyword))
        : folderDocuments;

      return documents.length ? [{ folder, documents }] : [];
    });
    const visibleDocumentCount = visibleFolders.reduce((total, group) => total + group.documents.length, 0);

    if (!availableDocuments.length) {
      return <div className={OUTLINE_KNOWLEDGE_EMPTY}>暂无已完成的知识库文档，可先到知识库上传并处理完成后再选择。</div>;
    }

    return (
      <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-2.5 overflow-hidden">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 max-[860px]:grid-cols-1 max-[860px]:gap-1.5">
          <input
            className={OUTLINE_KNOWLEDGE_SEARCH}
            value={knowledgeSearch}
            onChange={(event) => setKnowledgeSearch(event.target.value)}
            disabled={knowledgePickingDisabled}
            placeholder="搜索文件夹或文档"
          />
          <span className="whitespace-nowrap text-xs text-ink-muted">{keyword ? `匹配 ${visibleDocumentCount} 个文档` : `共 ${availableDocuments.length} 个可用文档`}</span>
        </div>
        <div className={OUTLINE_KNOWLEDGE_GRID}>
          <div className={OUTLINE_KNOWLEDGE_BROWSER}>
            <div className={OUTLINE_KNOWLEDGE_PANE_HEAD}>
              <strong className="text-[13px] text-ink">知识库</strong>
              <span className="text-xs text-ink-muted">{visibleFolders.length} 个文件夹</span>
            </div>
            <div className={OUTLINE_KNOWLEDGE_FOLDER_LIST}>
              {visibleFolders.length ? visibleFolders.map(({ folder, documents }) => {
                const expanded = keyword ? true : expandedKnowledgeFolderIds.has(folder.id);
                const selectedCount = documents.filter((document) => draftKnowledgeDocumentIds.includes(document.id)).length;

                return (
                  <section className={OUTLINE_KNOWLEDGE_FOLDER} key={folder.id}>
                    <div className={OUTLINE_KNOWLEDGE_FOLDER_HEAD}>
                      <button type="button" className={OUTLINE_KNOWLEDGE_FOLDER_TOGGLE} onClick={() => toggleKnowledgeFolder(folder.id)} disabled={Boolean(keyword)} aria-expanded={expanded}>
                        <span className="w-3.5 text-xs text-ink-muted">{expanded ? '▾' : '▸'}</span>
                        <strong className={OUTLINE_KNOWLEDGE_STRONG}>{folder.name}</strong>
                      </button>
                      <small className={OUTLINE_KNOWLEDGE_SMALL}>{documents.length} 个 / 已选 {selectedCount}</small>
                      <div className="flex gap-1">
                        <button type="button" className={OUTLINE_KNOWLEDGE_ACTION} onClick={() => selectFolderDocuments(documents)} disabled={knowledgePickingDisabled}>全选</button>
                        <button type="button" className={OUTLINE_KNOWLEDGE_ACTION} onClick={() => clearFolderDocuments(documents)} disabled={knowledgePickingDisabled || !selectedCount}>取消</button>
                      </div>
                    </div>
                    {expanded && (
                      <div className={OUTLINE_KNOWLEDGE_DOC_LIST}>
                        {documents.map((document) => {
                          const selected = draftKnowledgeDocumentIds.includes(document.id);

                          return (
                            <label className={`${OUTLINE_KNOWLEDGE_DOC} ${selected ? 'bg-brand-subtle' : 'bg-transparent'}`} key={document.id}>
                              <input
                                type="checkbox"
                                className="m-0"
                                checked={selected}
                                disabled={knowledgePickingDisabled}
                                onChange={() => toggleDraftKnowledgeDocument(document)}
                              />
                              <strong className={OUTLINE_KNOWLEDGE_STRONG} title={document.file_name}>{document.file_name}</strong>
                              <small className={OUTLINE_KNOWLEDGE_SMALL}>{document.item_count || 0} 条</small>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              }) : <div className={OUTLINE_KNOWLEDGE_EMPTY_COMPACT}>没有匹配的知识库文档</div>}
            </div>
          </div>
          <aside className={OUTLINE_KNOWLEDGE_SELECTED_PANE}>
            <div className={OUTLINE_KNOWLEDGE_PANE_HEAD}>
              <strong className="text-[13px] text-ink">本次已选</strong>
              <button type="button" className={OUTLINE_KNOWLEDGE_ACTION} onClick={clearDraftKnowledgeDocuments} disabled={knowledgePickingDisabled || !draftKnowledgeDocumentIds.length}>清空</button>
            </div>
            {selectedDocuments.length ? (
              <div className={OUTLINE_KNOWLEDGE_SELECTED_LIST}>
                {selectedDocuments.map((document) => (
                  <div className={OUTLINE_KNOWLEDGE_SELECTED_ITEM} key={document.id}>
                    <strong className={OUTLINE_KNOWLEDGE_STRONG} title={document.file_name}>{document.file_name}</strong>
                    <button type="button" className={OUTLINE_KNOWLEDGE_ACTION} onClick={() => removeDraftKnowledgeDocument(document.id)} disabled={knowledgePickingDisabled}>移除</button>
                  </div>
                ))}
              </div>
            ) : (
              <div className={`${OUTLINE_KNOWLEDGE_EMPTY_COMPACT} m-2 min-h-[calc(100%_-_16px)]`}>未选择知识库文档</div>
            )}
          </aside>
        </div>
      </div>
    );
  };

  return (
    <div className="grid h-full min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden">
      <section className={OUTLINE_COMMAND_BAR}>
        <div>
          <span className={SECTION_KICKER}>STEP 03</span>
          <strong className="mb-[5px] mt-[7px] block text-2xl tracking-[-0.025em] text-ink">目录生成</strong>
          <p className="m-0 text-ink-secondary">{isExpansionWorkflow ? `当前成册模式：${outlineModeLabels[outlineMode]}；原方案目录使用方式：${outlineExpansionModeLabels[outlineExpansionMode]}；参考知识库：${referenceKnowledgeDocumentIds.length ? `已选择 ${referenceKnowledgeDocumentIds.length} 个文档` : '未选择'}。` : `当前成册模式：${outlineModeLabels[outlineMode]}；参考知识库：${referenceKnowledgeDocumentIds.length ? `已选择 ${referenceKnowledgeDocumentIds.length} 个文档` : '未选择'}。`}</p>
          {(bidTemplateMeta || bidTemplateTenderSources.length > 0) && (
            <details className={OUTLINE_BID_STATUS}>
              <summary>
                商务模板与原件：
                {bidTemplateMeta
                  ? `已抽取 ${bidTemplateMeta.chapters?.length || 0} 章 / ${bidTemplateMeta.fieldCount || 0} 个字段${bidTemplateMeta.classificationSource === 'ai' ? ` · AI 语义分类${bidTemplateMeta.aiGroupCount && bidTemplateMeta.aiGroupCount > 1 ? `（${bidTemplateMeta.aiGroupCount} 组）` : ''}${bidTemplateMeta.aiRepairRounds ? ` · 校验修复 ${bidTemplateMeta.aiRepairRounds} 轮` : ''}` : bidTemplateMeta.classificationSource === 'local' ? ' · 本地规则分类' : ''}`
                  : '尚未抽取'}
                ；可用 Word 原件 {bidTemplateTenderSources.filter((source) => source.sourceDocxPath).length} / {bidTemplateTenderSources.length} 份
              </summary>
              <div className={OUTLINE_BID_STATUS_BODY}>
                {bidTemplateTenderSources.length > 0 ? (
                  <ul className={OUTLINE_BID_LIST}>
                    {bidTemplateTenderSources.map((source) => (
                      <li key={source.id}>
                        {source.fileName}：
                        {source.sourceDocxPath
                          ? '已保留 Word 原件，可参与多原件定位与抽章'
                          : source.sourceDocxError
                            ? `无可用 Word 原件（${source.sourceDocxError}）`
                            : source.pdfHasTextLayer === false
                              ? '扫描件 PDF，未检测到文字层，无法提取商务模板'
                              : '未保留 Word 原件（请上传 Word 或文字版 PDF）'}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={OUTLINE_BID_NOTE}>尚未导入招标文件原件。</p>
                )}
                {bidTemplateMeta?.chapters?.length ? (
                  <ul className={OUTLINE_BID_CHAPTERS}>
                    {bidTemplateMeta.chapters.map((chapter) => (
                      <li key={chapter.id || chapter.title}>
                        <strong>{chapter.title}</strong>
                        {chapter.content_mode && <span> · {bidTemplateModeLabels[chapter.content_mode] || chapter.content_mode}</span>}
                        {chapter.rule_page && <span> · 规则表</span>}
                        {chapter.auto_fill === false && <span> · 人工填写</span>}
                        {chapter.source && <span> · 来源：{chapter.source.split('/').filter(Boolean).pop()}</span>}
                        {(chapter.source_candidates?.length || 0) > 1 && (
                          <span> · 候选原件 {chapter.source_candidates?.length} 份</span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {ambiguousBidTemplateChapters.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <p className="text-xs text-ink-secondary">
                      有 {ambiguousBidTemplateChapters.length} 个商务章节同时命中多份 Word 原件，可人工指定来源后重新抽取。
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setBidTemplateSourceDialogOpen(true)}
                      disabled={bidTemplateActionBusy || generating || classificationRunning}
                    >
                      人工选源重抽
                    </Button>
                  </div>
                )}
                {bidTemplateMeta?.warnings?.length ? (
                  <div className={OUTLINE_BID_WARNINGS}>
                    <strong>抽取提示（{bidTemplateMeta.warnings.length}）</strong>
                    <ul>
                      {bidTemplateMeta.warnings.slice(0, 20).map((warning, index) => (
                        <li key={`${index}-${warning.slice(0, 20)}`}>{warning}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {bidTemplateMeta && (
                  <p className={OUTLINE_BID_NOTE}>
                    抽取时按各章节 content_mode 注入专项指南（规则和页码/通用模板填写/投标书/政策声明/产品配置/节能清单等）；多份 Word 原件按标题相似度选定来源并记录告警，命中多份原件的章节可点“人工选源重抽”指定来源。
                  </p>
                )}
              </div>
            </details>
          )}
        </div>
        <div className={OUTLINE_COMMAND_ACTIONS}>
          {(outlineMode !== 'aligned' || bidTemplateMeta) && (
            <Button
              variant="secondary"
              size="lg"
              onClick={() => void extractBidTemplate()}
              disabled={bidTemplateActionBusy || generating || classificationRunning || !outlineData?.outline?.length}
              title="从招标原件 Word 抽取商务章节模板并扫描待填字段（整本导出时自动并入）"
            >
              {bidTemplateExtractionRunning || bidTemplateBusy ? '正在抽取商务模板' : bidTemplateMeta ? `重新抽取商务模板（${bidTemplateMeta.chapters?.length || 0} 章）` : '抽取商务模板'}
            </Button>
          )}
          {bidTemplateMeta && bidTemplateFields.length > 0 && (
            <Button
              variant="secondary"
              size="lg"
              onClick={() => setBidTemplateFieldsOpen(true)}
              disabled={bidTemplateBusy || bidTemplateExtractionRunning || generating || classificationRunning || businessTablesRunning || outlineAdjustmentRunning}
              title="填写商务模板字段并回填生成填写后的 Word 模板（整本导出自动使用）"
            >
              {bidTemplateHasFilled ? `修改商务模板字段（${bidTemplateFields.length}）` : `填写商务模板字段（${bidTemplateFields.length}）`}
            </Button>
          )}
          {businessTableLeafCount > 0 && (
            <Button
              variant="secondary"
              size="lg"
              onClick={() => void generateBusinessTables()}
              disabled={bidTemplateActionBusy || businessTablesBusy || generating || classificationRunning || contentMutationLocked || sorting}
              title="按招标分析结果与全局事实，为规则和页码 / 开标一览表 / 已标价工程量清单等章节生成表格正文（缺失数据标记为【待填写】）"
            >
              {businessTablesRunning || businessTablesBusy ? '正在生成商务表格' : `生成商务表格（${businessTableLeafCount} 节）`}
            </Button>
          )}
          <Button
            variant="secondary"
            size="lg"
            onClick={() => setOutlineAdjustmentOpen(true)}
            disabled={bidTemplateActionBusy || generating || classificationRunning || contentMutationLocked || !outlineData?.outline?.length}
            title="用自然语言增量调整目录树；结构校验失败时不会保存"
          >
            {outlineAdjustmentRunning ? 'AI 正在调整目录' : 'AI 调整目录'}
          </Button>
          <button
            type="button"
            className={OUTLINE_CONFIG_ACTION}
            onClick={openGenerationDialog}
            disabled={generating || classificationRunning || sorting || contentMutationLocked || sideTaskRunning || !projectOverview || !techRequirements}
            aria-label="打开目录生成配置"
            title="目录生成配置"
          >
            <SettingsIcon aria-hidden="true" />
          </button>
          <Button variant="primary" size="lg" onClick={openGenerationDialog} disabled={generating || classificationRunning || sorting || contentMutationLocked || sideTaskRunning || !projectOverview || !techRequirements}>
            {generating ? 'AI 正在生成目录' : outlineData ? '重新生成目录' : '生成目录'}
          </Button>
          {generating && (
            <Button variant="secondary" size="lg" onClick={() => void cancelOutlineGeneration()} disabled={cancellingOutline}>
              {cancellingOutline ? '正在取消...' : '取消生成'}
            </Button>
          )}
        </div>
        {activeSideTask && activeSideTask.task && (
          <div className="col-span-full grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg border border-brand-subtle bg-surface-subtle px-3.5 py-2.5">
            <div className="grid min-w-0 gap-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                <strong className="text-ink">{activeSideTask.label}</strong>
                <span className="font-extrabold text-brand">{Math.max(5, Math.min(99, activeSideTask.task.progress || 5))}%</span>
                <span className="min-w-0 truncate text-ink-secondary">
                  {activeSideTask.task.logs?.[activeSideTask.task.logs.length - 1] || '任务正在执行…'}
                </span>
              </div>
              <div
                className="relative h-2 overflow-hidden rounded-full bg-brand-subtle"
                role="progressbar"
                aria-label={`${activeSideTask.label}进度`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(activeSideTask.task.progress || 0)}
              >
                <span
                  className="block h-full rounded-full bg-brand transition-[width] duration-200"
                  style={{ width: `${Math.max(5, Math.min(99, activeSideTask.task.progress || 5))}%` }}
                />
              </div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (activeSideTask.task?.type) {
                  void cancelSideTask(activeSideTask.task.type, `用户取消${activeSideTask.label}任务`).catch((error) => {
                    showToast(error instanceof Error ? error.message : '取消任务失败', 'error');
                  });
                }
              }}
            >
              取消任务
            </Button>
          </div>
        )}
      </section>

      <section className={OUTLINE_WORKSPACE}>
        <aside className={`${OUTLINE_PROGRESS_PANEL} ${proposalCoverage ? 'grid-rows-[auto_auto_auto_minmax(0,1fr)]' : 'grid-rows-[auto_auto_minmax(0,1fr)]'}`}>
          <div className={OUTLINE_RESULT_HEAD}>
            <strong>生成过程</strong>
            <span>{statusText}</span>
          </div>
          <div className={`grid border-b border-line px-3.5 py-3 ${progressCollapsed ? 'gap-0' : 'gap-2.5'}`}>
            <button type="button" className="group grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 border-0 bg-transparent p-0 text-left" onClick={() => setProgressCollapsed((prev) => !prev)} aria-expanded={!progressCollapsed}>
              <span className="text-[13px] font-extrabold text-ink-secondary">生成进度</span>
              <strong className="text-sm text-brand">{progress}%</strong>
              <em className="rounded-full bg-line px-2 py-1 text-xs font-extrabold not-italic text-ink-muted transition-colors group-hover:bg-brand-subtle group-hover:text-brand">{progressCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!progressCollapsed && (
              <div className="grid gap-2">
                <div className="relative m-0 h-2.5 overflow-hidden rounded-full bg-brand-subtle" aria-label={`目录生成进度 ${progress}%`}>
                  <span className="block h-full rounded-full bg-brand transition-[width] duration-[180ms]" style={{ width: `${progress}%` }} />
                </div>
                <p className="m-0 text-xs leading-[1.55] text-ink-muted">{statusMessage}</p>
                {(elapsedText || staleText) && (
                  <div className="flex flex-wrap gap-2">
                    {elapsedText && <span className="rounded-full border border-line bg-line px-2 py-[5px] text-xs font-extrabold text-ink-muted">{elapsedText}</span>}
                    {staleText && <span className="rounded-full border border-line bg-line px-2 py-[5px] text-xs font-extrabold text-ink-muted">{staleText}</span>}
                  </div>
                )}
                {taskFailed && <small className="m-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]">{task?.error || latestLog || '目录生成失败'}</small>}
                {agentV2Text && <small className="m-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]">{agentV2Text}</small>}
              </div>
            )}
          </div>
          {proposalCoverage && (
            <section className="mx-4 mt-3.5 grid gap-2.5 rounded-lg border border-[var(--status-success)]/20 bg-surface p-3.5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-black text-[var(--status-success)]">响应方案覆盖矩阵</span>
                <strong className="text-[13px] font-black text-[var(--status-success)]">{proposalCoverage.covered_total}/{proposalCoverage.total} 覆盖</strong>
              </div>
              <p className="m-0 text-xs leading-[1.6] text-ink-secondary">来源：{proposalCoverage.source_title || '技术/响应方案章节要求'}</p>
              <div className="flex flex-wrap items-center gap-2" aria-label="响应方案章节要求覆盖统计">
                <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE.covered}`}>已覆盖 {proposalCoverage.covered}</span>
                <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE.repaired}`}>已修复 {proposalCoverage.repaired}</span>
                {proposalCoverage.partial > 0 && <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE.partial}`}>待复核 {proposalCoverage.partial}</span>}
                <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE.missing}`}>缺失 {proposalCoverage.missing}</span>
              </div>
              <button type="button" className="justify-self-start rounded-full border border-brand-subtle bg-surface-subtle px-3 py-2 text-xs font-black text-brand shadow-sm hover:border-brand/30 hover:bg-surface focus-visible:border-brand/30 focus-visible:bg-surface focus-visible:outline-none" onClick={() => setCoverageDialogOpen(true)}>
                查看覆盖明细
              </button>
            </section>
          )}
          <div className={OUTLINE_PROGRESS_LOG} ref={logListRef}>
            {progressLogs.length ? progressLogs.map((item, index) => (
              <p className={`m-0 rounded-lg border bg-surface px-3.5 py-3 leading-[1.65] ${index === progressLogs.length - 1 ? 'border-brand-subtle text-ink shadow-sm' : 'border-line text-ink-secondary'}`} key={`${item}-${index}`}>{item}</p>
            )) : <p className="m-0 rounded-lg border border-line bg-surface px-3.5 py-3 leading-[1.65] text-ink-secondary">等待生成任务启动。</p>}
          </div>
        </aside>

        <section className={OUTLINE_TREE_PANEL}>
          <div className={`${OUTLINE_RESULT_HEAD} [&>div:first-child]:grid [&>div:first-child]:gap-1`}>
            <div>
              <strong>目录结构</strong>
              <span>
                {activeOutlineData?.outline?.length || 0} 个一级目录
                {sorting ? ' · 排序中' : ''}
                {classificationRunning
                  ? ' · 正在识别待分类节点'
                  : classificationFailed
                    ? ' · 分类失败'
                    : unclassifiedLeafCount > 0
                      ? ` · ${unclassifiedLeafCount} 个待分类`
                      : ''}
              </span>
            </div>
            <div className="flex flex-none flex-wrap justify-end gap-2">
              {sorting ? (
                <>
                  <button type="button" className={OUTLINE_TREE_TOOL_NEUTRAL} onClick={() => { void saveSorting().catch((error) => showToast(error instanceof Error ? error.message : '保存排序失败', 'error')); }} disabled={savingSort}>
                    {savingSort ? '正在保存...' : '保存排序'}
                  </button>
                  <button type="button" className={OUTLINE_TREE_TOOL} onClick={expandAllItems} disabled={!activeOutlineData?.outline?.length}>全部展开</button>
                  <button type="button" className={OUTLINE_TREE_TOOL} onClick={collapseAllItems} disabled={!activeOutlineData?.outline?.length}>全部折叠</button>
                </>
              ) : (
                <>
                {unclassifiedLeafCount > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2"
                    loading={classificationRunning}
                    onClick={() => void classifyUnclassifiedNodes()}
                    disabled={classificationRunning || generating || contentMutationLocked || sorting}
                    title={classificationFailed ? classificationTask?.error || '上次分类失败，可重试' : '让 Agent 识别目录中待分类叶子的内容模式与规则依据'}
                  >
                    {classificationRunning ? '识别分类中...' : `识别待分类节点（${unclassifiedLeafCount}）`}
                  </Button>
                )}
                {outlineData && (
                <button type="button" className={OUTLINE_TREE_TOOL_NEUTRAL} onClick={() => { void addRootItem(); }} disabled={outlineMutationLocked}>
                  添加一级目录
                </button>
                )}
                {outlineData && (
                  <button type="button" className={OUTLINE_TREE_TOOL} onClick={startSorting} disabled={outlineMutationLocked || !outlineData?.outline?.length}>目录排序</button>
                )}
                <button type="button" className={OUTLINE_TREE_TOOL} onClick={expandAllItems} disabled={!activeOutlineData?.outline?.length}>全部展开</button>
                <button type="button" className={OUTLINE_TREE_TOOL} onClick={collapseAllItems} disabled={!activeOutlineData?.outline?.length}>全部折叠</button>
                </>
              )}
            </div>
          </div>
          {activeOutlineData?.outline?.length ? (
            <div className={`${OUTLINE_TREE_LIST} ${sorting ? 'select-none' : ''}`}>
              {activeOutlineData.outline.map((item) => renderItem(item))}
            </div>
          ) : (
            <div className={OUTLINE_EMPTY_STATE}>
              <strong>尚未生成目录</strong>
              <p>先完成招标文件解析，再生成技术方案目录。</p>
            </div>
          )}
        </section>

        <aside className={OUTLINE_DETAIL_PANEL}>
          <div className={`${OUTLINE_RESULT_HEAD} [&>div:first-child]:grid [&>div:first-child]:gap-1`}>
            <div>
              <strong>目录项详情</strong>
              <span>{selectedItem ? selectedItem.id : '未选择'}</span>
            </div>
          </div>
          {selectedItem ? (
            <div className={OUTLINE_DETAIL_BODY}>
              {(generating || contentMutationLocked || sorting) && (
                <div className="rounded-lg border border-[var(--status-warning)]/20 bg-[var(--status-warning-bg)] px-3.5 py-3 leading-[1.65] text-[var(--status-warning)]">
                  {sorting
                    ? '目录排序中，当前目录暂不可编辑。'
                    : contentMutationLocked
                      ? '正文生成任务正在运行或暂停中，当前目录暂不可编辑。'
                      : '目录生成任务正在运行，当前目录暂不可编辑，避免覆盖后台生成结果。'}
                </div>
              )}
              {editingItemId === selectedItem.id ? (
                <>
                  <label className="grid gap-2">
                    <span className="text-[13px] font-extrabold text-ink-secondary">标题</span>
                    <input className={OUTLINE_FIELD} value={editTitle} onChange={(event) => setEditTitle(event.target.value)} disabled={outlineMutationLocked || sorting} />
                  </label>
                  <label className="grid gap-2">
                    <span className="text-[13px] font-extrabold text-ink-secondary">描述</span>
                    <textarea className={`${OUTLINE_FIELD} min-h-40 resize-y`} value={editDescription} onChange={(event) => setEditDescription(event.target.value)} disabled={outlineMutationLocked || sorting} />
                  </label>
                  <div className="flex flex-wrap gap-2.5">
                    <Button variant="primary" size="lg" onClick={() => { void saveEditing(); }} disabled={outlineMutationLocked || sorting}>保存</Button>
                    <Button variant="secondary" size="lg" onClick={() => setEditingItemId(null)}>取消</Button>
                  </div>
                </>
              ) : (
                <>
                  <h3 className="m-0 text-[22px] tracking-[-0.02em] text-ink">{selectedItem.title}</h3>
                  <p className="m-0 leading-[1.75] text-ink-secondary">{selectedItem.description || '无描述'}</p>
                  {selectedItem.isMirror && (
                    <div className="grid gap-1.5 rounded-lg border border-brand-subtle bg-surface px-3.5 py-3">
                      <span className="text-[13px] font-black text-brand">镜像搬运</span>
                      <small className="text-xs text-ink-secondary">跳过正文 LLM，逐字搬运招标采购需求原文。</small>
                    </div>
                  )}
                  {selectedItem.source_requirement_title && <small className="m-0 leading-[1.75] text-ink-secondary">来源评分项：{selectedItem.source_requirement_title}</small>}
                  {selectedCoverageItems.length > 0 && (
                    <div className="grid gap-2 rounded-lg border border-[var(--status-success)]/20 bg-surface p-3.5">
                      <strong className="text-[13px] font-black text-[var(--status-success)]">响应方案覆盖</strong>
                      {selectedCoverageItems.map((coverageItem) => (
                        <button
                          type="button"
                          key={coverageItem.index}
                          className={`${COVERAGE_DETAIL_ROW} ${COVERAGE_DETAIL_ROW_TONE[coverageItem.status]}`}
                          onClick={() => {
                            focusCoverageItem(coverageItem);
                            setCoverageDialogOpen(true);
                          }}
                        >
                          <span>{getCoverageStatusLabel(coverageItem.status)}</span>
                          <em>#{coverageItem.index}</em>
                          <p>{coverageItem.requirement}</p>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2.5">
                    <Button variant="primary" size="lg" onClick={() => startEditing(selectedItem)} disabled={outlineMutationLocked || sorting}>编辑</Button>
                    <Button variant="secondary" size="lg" onClick={() => { void addChildItem(selectedItem.id); }} disabled={outlineMutationLocked || sorting}>添加子目录</Button>
                    <Button variant="danger" size="lg" onClick={() => { void removeItem(selectedItem.id); }} disabled={outlineMutationLocked || sorting}>删除</Button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className={OUTLINE_EMPTY_STATE}>
              <strong>选择一个目录项</strong>
              <p>在左侧目录树中选择章节后，可查看并编辑标题和描述。</p>
            </div>
          )}
        </aside>
      </section>

      <Dialog.Root open={coverageDialogOpen} onOpenChange={setCoverageDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={OUTLINE_COVERAGE_DIALOG}>
            <div className="flex items-start justify-between gap-[18px] max-[860px]:flex-col max-[860px]:items-stretch">
              <div className="grid min-w-0 gap-1.5">
                <Dialog.Title className="m-0 text-2xl leading-[1.2] tracking-[-0.03em] text-ink">响应方案章节要求覆盖矩阵</Dialog.Title>
                <Dialog.Description className="m-0 text-[13px] leading-[1.6] text-ink-secondary">
                  用于解释 STEP03 最终目录如何覆盖招标文件中的「{proposalCoverage?.source_title || '技术/响应方案'}」章节要求。
                </Dialog.Description>
              </div>
              {proposalCoverage && (
                <div className={OUTLINE_COVERAGE_DIALOG_STATS} aria-label="覆盖矩阵统计">
                  <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE.covered}`}>已覆盖 {proposalCoverage.covered}</span>
                  <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE.repaired}`}>已修复 {proposalCoverage.repaired}</span>
                  {proposalCoverage.partial > 0 && <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE.partial}`}>待复核 {proposalCoverage.partial}</span>}
                  <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE.missing}`}>缺失 {proposalCoverage.missing}</span>
                </div>
              )}
            </div>

            {proposalCoverage ? (
              <>
                <div className={OUTLINE_COVERAGE_SOURCE}>
                  <span className="text-[13px] font-black text-brand">来源章节：{proposalCoverage.source_title || '技术/响应方案章节要求'}</span>
                  <p className="m-0 text-[13px] leading-[1.65] text-ink-secondary">系统优先按技术评分表生成主目录，再用响应方案章节要求做覆盖审查；缺失项会在最终审核阶段补齐，并在此标记为“已修复”。</p>
                </div>
                <div className={OUTLINE_COVERAGE_TABLE_WRAP}>
                  <table className={OUTLINE_COVERAGE_TABLE}>
                    <thead>
                      <tr>
                        <th>序号</th>
                        <th>招标文件要求</th>
                        <th>覆盖状态</th>
                        <th>匹配目录节点</th>
                        <th>判断依据</th>
                      </tr>
                    </thead>
                    <tbody>
                      {proposalCoverage.items.map((coverageItem) => {
                        const primaryMatch = coverageItem.matches?.[0];
                        const isActiveCoverage = activeCoverageIndex === coverageItem.index;
                        return (
                          <tr
                            className={isActiveCoverage ? 'bg-brand-subtle shadow-[inset_4px_0_0_var(--brand)]' : ''}
                            key={coverageItem.index}
                            tabIndex={0}
                            onClick={() => focusCoverageItem(coverageItem)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                focusCoverageItem(coverageItem);
                              }
                            }}
                          >
                            <td>{coverageItem.index}</td>
                            <td>{coverageItem.requirement}</td>
                            <td>
                              <span className={`${COVERAGE_PILL} ${COVERAGE_PILL_TONE[coverageItem.status]}`}>
                                {getCoverageStatusLabel(coverageItem.status)}
                              </span>
                            </td>
                            <td>
                              {primaryMatch ? (
                                <span className="font-black leading-[1.55] text-brand">{primaryMatch.node_path || primaryMatch.node_title}</span>
                              ) : (
                                <span className="font-black text-[var(--status-danger)]">未匹配</span>
                              )}
                            </td>
                            <td>{coverageItem.evidence}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className={OUTLINE_COVERAGE_FOOTER}>
                  <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">点击任一行，会在中间目录树高亮对应节点，并在右侧展示覆盖依据。</p>
                  <div className="flex flex-none gap-2.5 max-[860px]:justify-end">
                    <Button variant="secondary" size="lg" onClick={exportCoverageDetail}>导出明细</Button>
                    <Dialog.Close asChild>
                      <Button variant="primary" size="lg">关闭</Button>
                    </Dialog.Close>
                  </div>
                </div>
              </>
            ) : (
              <div className={OUTLINE_EMPTY_STATE}>
                <strong>暂无覆盖矩阵</strong>
                <p>仅当招标文件中识别到明确的技术/响应方案章节要求后，目录生成完成才会产生覆盖矩阵。</p>
              </div>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={generationDialogOpen} onOpenChange={setGenerationDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={OUTLINE_CONFIG_CARD}>
            <Dialog.Title className="sr-only">{outlineData ? '重新生成目录' : '生成目录'}</Dialog.Title>
            <Dialog.Description className="sr-only">选择本次目录生成方式和参考知识库。</Dialog.Description>

            <div className={OUTLINE_CONFIG_BODY}>
              <div className={OUTLINE_CONFIG_LEFT}>
                {renderOutlineModePicker()}
                {renderOutlineExpansionModePicker()}
                <section className={OUTLINE_CONFIG_SECTION}>
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center justify-between gap-[18px] rounded-lg border border-line bg-surface-subtle p-4">
                    <div className="grid min-w-0 gap-[3px]">
                      <strong className="text-[15px] text-ink">生成「项目概述」镜像章</strong>
                      <span className="text-[12.5px] leading-[1.5] text-ink-muted">镜像招标「采购需求」原文作为「项目概述」独立顶级章节；关闭则仅按评分矩阵生成目录。</span>
                    </div>
                    <label className={OUTLINE_SWITCH_WRAPPER}>
                      <input
                        type="checkbox"
                        className={OUTLINE_SWITCH_INPUT}
                        checked={draftMirrorProcurement}
                        onChange={(event) => setDraftMirrorProcurement(event.target.checked)}
                      />
                      <span className={OUTLINE_SWITCH_TRACK} aria-hidden="true" />
                      <span className={OUTLINE_SWITCH_THUMB} aria-hidden="true" />
                    </label>
                  </div>
                </section>
                <section className={OUTLINE_WORD_CONTROL}>
                  <div className={OUTLINE_CONFIG_HEAD}>
                    <strong className="text-[15px] text-ink">全文字数/页数预设</strong>
                    <span className="text-[13px] text-ink-muted">0 表示不控制</span>
                  </div>
                  <p className="-mt-1 mb-0 text-[12.5px] leading-[1.6] text-ink-muted">
                    在目录生成阶段预设全文规模，系统会据此推导建议小节数量；STEP 05 正文生成将读取本次目录快照执行字数控制。生成目录后若修改字数设置，需要重新生成目录才能生效。
                  </p>
                  <div className="grid grid-cols-3 gap-2.5">
                    <label className="grid min-w-0 gap-1.5">
                      <span className="text-xs font-bold text-ink-secondary">最少字数（万）</span>
                      <input
                        type="number"
                        className={OUTLINE_WORD_INPUT}
                        min="0"
                        step="0.1"
                        value={draftOutlineWordControlOptions.minWordsWan}
                        onChange={(event) => setDraftOutlineWordControlOptions((prev) => ({ ...prev, minWordsWan: normalizeWordWan(event.target.value) }))}
                      />
                    </label>
                    <label className="grid min-w-0 gap-1.5">
                      <span className="text-xs font-bold text-ink-secondary">最多字数（万）</span>
                      <input
                        type="number"
                        className={OUTLINE_WORD_INPUT}
                        min="0"
                        step="0.1"
                        value={draftOutlineWordControlOptions.maxWordsWan}
                        onChange={(event) => setDraftOutlineWordControlOptions((prev) => ({ ...prev, maxWordsWan: normalizeWordWan(event.target.value) }))}
                      />
                    </label>
                    <label className="grid min-w-0 gap-1.5">
                      <span className="text-xs font-bold text-ink-secondary">每小节字数（万）</span>
                      <input
                        type="number"
                        className={OUTLINE_WORD_INPUT}
                        min="0"
                        step="0.05"
                        value={draftOutlineWordControlOptions.wordsPerSectionWan}
                        onChange={(event) => setDraftOutlineWordControlOptions((prev) => ({ ...prev, wordsPerSectionWan: normalizeWordWan(event.target.value) }))}
                      />
                    </label>
                  </div>
                  <label className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-lg border border-line bg-surface p-3">
                    <span className="grid min-w-0 gap-0.5">
                      <strong className="text-[13px] text-ink">强控小节字数</strong>
                      <small className="text-xs text-ink-muted">开启后优先控制每小节字数；未开启时仅控制总字数。</small>
                    </span>
                    <span className={OUTLINE_SWITCH_WRAPPER}>
                      <input
                        type="checkbox"
                        className={OUTLINE_SWITCH_INPUT}
                        checked={draftOutlineWordControlOptions.forceSectionWords}
                        onChange={(event) => setDraftOutlineWordControlOptions((prev) => ({ ...prev, forceSectionWords: event.target.checked }))}
                      />
                      <span className={OUTLINE_SWITCH_TRACK} aria-hidden="true" />
                      <span className={OUTLINE_SWITCH_THUMB} aria-hidden="true" />
                    </span>
                  </label>
                  <div className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-2 rounded-lg bg-surface px-3 py-2.5 text-xs text-ink-secondary">
                    <span>预估页数</span>
                    <strong className="text-lg text-brand">
                      {draftOutlineWordControlOptions.minWordsWan || draftOutlineWordControlOptions.maxWordsWan
                        ? `${Math.max(1, Math.round(((draftOutlineWordControlOptions.minWordsWan || draftOutlineWordControlOptions.maxWordsWan) * 10000) / 500))} 页起`
                        : '--'}
                    </strong>
                    <small className="overflow-hidden text-ellipsis whitespace-nowrap text-ink-muted">按约 500 字/页粗估，仅供目录规划参考。</small>
                  </div>
                </section>
                {developerMode && (
                  <section className={OUTLINE_CONFIG_SECTION}>
                    <label className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 rounded-lg border border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] p-3.5">
                      <span className="grid min-w-0 gap-[5px]">
                        <strong className="text-sm text-[var(--status-warning)]">强制 Agent 修复目录</strong>
                        <small className="text-xs leading-[1.6] text-[var(--status-warning)]">本次目录生成会在最终保存前强制进入 OpenCode Agent 修复链路，用于验证 Agent workspace、结果 JSON 和程序校验。</small>
                      </span>
                      <span className={OUTLINE_SWITCH_WRAPPER}>
                        <input
                          type="checkbox"
                          className={OUTLINE_SWITCH_INPUT}
                          checked={draftForceOutlineAgentRepair}
                          onChange={(event) => setDraftForceOutlineAgentRepair(event.target.checked)}
                        />
                        <span className={OUTLINE_SWITCH_TRACK} aria-hidden="true" />
                        <span className={OUTLINE_SWITCH_THUMB} aria-hidden="true" />
                      </span>
                    </label>
                  </section>
                )}
              </div>
              <section className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden">
                <div className={OUTLINE_CONFIG_HEAD}>
                  <strong className="text-[15px] text-ink">参考知识库</strong>
                  <span className="text-[13px] text-ink-muted">已选择 {draftKnowledgeDocumentIds.length} 个文档</span>
                </div>
                {renderKnowledgePicker()}
              </section>
            </div>

            <div className={OUTLINE_CONFIG_ACTIONS}>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg">取消</Button>
              </Dialog.Close>
              <Button variant="secondary" size="lg" onClick={saveOutlineConfig} disabled={generating || contentMutationLocked}>
                保存配置
              </Button>
              <Button variant="primary" size="lg" onClick={generateOutline} disabled={generating || contentMutationLocked || !projectOverview || !techRequirements}>
                开始生成
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {outlineConfirmDialog}
      <BusinessTemplateFieldsDialog
        open={bidTemplateFieldsOpen}
        onOpenChange={setBidTemplateFieldsOpen}
        fields={bidTemplateFields}
        values={bidTemplateValues}
        ruleTables={bidTemplateRuleTables}
        hasFilled={bidTemplateHasFilled}
        saving={bidTemplateFieldsSaving}
        onSave={saveBidTemplateFields}
        onGenerateRuleTables={generateBidTemplateRuleTables}
        onAutoFill={autoFillBidTemplateFields}
        ruleTablesTask={bidTemplateRuleTablesTask}
        autoFillTask={bidTemplateAutoFillTask}
        onCancelTask={cancelSideTask}
      />
      <BidTemplateSourceDialog
        open={bidTemplateSourceDialogOpen}
        chapters={bidTemplateMeta?.chapters || []}
        busy={bidTemplateBusy || bidTemplateExtractionRunning}
        onCancel={() => { if (!bidTemplateBusy && !bidTemplateExtractionRunning) setBidTemplateSourceDialogOpen(false); }}
        onConfirm={(selections) => {
          setBidTemplateSourceDialogOpen(false);
          void extractBidTemplate(selections);
        }}
      />
      <AiAdjustmentDialog
        open={outlineAdjustmentOpen}
        onOpenChange={setOutlineAdjustmentOpen}
        title="AI 调整目录"
        description="用自然语言描述要增加、删除、重命名或合并的目录节点。AI 返回完整新目录并做结构校验，校验失败不会保存，原目录保持不变。"
        placeholder="例如：把“项目实施与运维”拆分为“实施计划”和“运维保障”两章，并保留全部子节点。"
        examples={[
          '把第三章拆分为“实施计划”和“运维保障”两章',
          '删除所有与评分无关的章节，并保留原有正文结构层级',
          '将每个一级章节下的子章节统一缩短为不超过 15 个字',
        ]}
        task={outlineAdjustmentTask}
        onStart={startOutlineAdjustment}
        onCancel={() => cancelSideTask('outline-adjustment', '用户取消目录 AI 调整任务')}
      />
    </div>
  );
}

export default OutlineEditPage;
