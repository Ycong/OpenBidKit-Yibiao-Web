import * as Dialog from '@radix-ui/react-dialog';
import { CircleHelp as CircleHelpIcon, Settings as SettingsIcon } from 'lucide-react';
import * as Popover from '@radix-ui/react-popover';
import * as Switch from '@radix-ui/react-switch';
import { memo, useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { ImageAttachmentPicker, MarkdownEditor, MarkdownFullscreenViewer, MarkdownRenderer, useToast } from '../../../shared/ui';
import { Button, Card, Select } from '../../../shared/ui/primitives';
import { cn } from '../../../shared/lib/cn';
import {
  releaseImageAttachments,
  uploadImageAttachmentDrafts,
  type ImageAttachmentDraft,
} from '../../../shared/ai/imageAttachments';
import type { ClientConfig, ImageModelStatus, OutlineData, OutlineItem } from '../../../shared/types';
import { countReadableWords } from '../../../shared/utils/wordCount';
import type { BackgroundTaskState, ConsistencyRepairMode, ContentGenerationOptions, ContentGenerationSectionStatus, ContentGenerationSections, ContentIllustrationKind, ContentIllustrationPlanState, ContentImageQuantity, ContentTableRequirement, OriginalPlanCoverageRepairMode, TechnicalPlanState, TechnicalPlanWorkflowKind } from '../types';
import { getDefaultImageLayoutShares, IMAGE_LAYOUT_OPTIONS, resolveImageLayoutShares } from '../utils/imageLayout';
import type { ExportFailureRecord } from '../../../shared/api/technical-plan';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
import { DEFAULT_EXPORT_FORMAT } from '../../../shared/types/exportFormat';
import { buildExportFormatCssVars } from '../../../shared/utils/exportFormatCss';
import { formatOutlineTitle } from '../../../shared/utils/outlineNumbering';
import WordPreviewDialog from '../components/WordPreviewDialog';
import BusinessChapterPreviewDialog from '../components/BusinessChapterPreviewDialog';
import aiImageExampleUrl from '../../../../assets/generate_img_example/ai.png';
import mermaidImageExampleUrl from '../../../../assets/generate_img_example/mermaid.png';
import htmlImageExampleUrl from '../../../../assets/generate_img_example/html.png';

interface ContentEditPageProps {
  workflowKind: TechnicalPlanWorkflowKind;
  outlineData: OutlineData | null;
  task?: BackgroundTaskState;
  adjustmentTask?: BackgroundTaskState;
  documentAdjustmentEnabled?: boolean;
  contentGenerationOptions?: ContentGenerationOptions;
  contentIllustrationPlan?: ContentIllustrationPlanState;
  sections: ContentGenerationSections;
  onContentGenerationOptionsChange: (options: ContentGenerationOptions) => Promise<void> | void;
  onContentSaved: (item: OutlineItem, content: string) => Promise<void> | void;
  onContentGenerationReset?: () => Promise<void>;
  onAdjustmentStateChange?: (next: Partial<TechnicalPlanState>) => void;
}

type TreeStatus = ContentGenerationSectionStatus | 'partial' | 'planning';

interface OutlineNodeMeta {
  status: TreeStatus;
  leafCount: number;
  words: number;
}

type ContentGenerationAction = 'start' | 'continue' | 'retry_minimum_words' | 'regenerate' | 'regenerate_section';

interface PendingMinimumWordsChoice {
  options: ContentGenerationOptions;
  imageModelAvailable: boolean;
  config: ClientConfig | null;
  currentWords: number;
  minimumWords: number;
}

type DraftContentGenerationOptions = ContentGenerationOptions;

const statusLabels: Record<TreeStatus, string> = {
  idle: '待生成',
  running: '生成中',
  success: '已生成',
  error: '失败',
  partial: '部分生成',
  planning: '编排中',
};

// 可由商务模板预览接口单独切章的章节内容类型（与商务模板抽取范围保持一致）。
const BUSINESS_TEMPLATE_PREVIEW_MODES = new Set([
  'template-fill',
  'bid-letter',
  'policy-declaration',
  'product-config-list',
  'priced-boq',
  'bid-opening-summary',
  'itemized-pricing',
  'energy-eco-list',
  'rule-page',
  'manual-fill',
]);

const imageModelStatusLabels: Record<ImageModelStatus, string> = {
  untested: '未测试',
  available: '可用',
  unavailable: '不可用',
};

const tableRequirementOptions: Array<{ value: ContentTableRequirement; label: string }> = [
  { value: 'none', label: '不要' },
  { value: 'light', label: '少量' },
  { value: 'moderate', label: '适中' },
  { value: 'heavy', label: '大量' },
];

const IMAGE_QUANTITY_OPTIONS: ContentImageQuantity[] = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

function isContentImageQuantity(value: unknown): value is ContentImageQuantity {
  return IMAGE_QUANTITY_OPTIONS.some((item) => item === value);
}

const consistencyRepairModeOptions: Array<{ value: ConsistencyRepairMode; label: string }> = [
  { value: 'agent', label: 'Agent 修复（推荐）' },
  { value: 'normal', label: '普通修复' },
];

const originalPlanCoverageRepairModeOptions: Array<{ value: OriginalPlanCoverageRepairMode; label: string }> = [
  { value: 'agent', label: 'Agent 修复（推荐）' },
  { value: 'normal', label: '普通修复' },
];

const illustrationKindLabels: Record<ContentIllustrationKind, string> = {
  html: 'HTML 图片',
  mermaid: 'SVG 图片',
  ai: 'AI 图片',
};

const illustrationKinds: ContentIllustrationKind[] = ['html', 'mermaid', 'ai'];

const imageGenerationExamples: Record<ContentIllustrationKind, { src: string; alt: string }> = {
  ai: { src: aiImageExampleUrl, alt: 'AI 生图示例' },
  mermaid: { src: mermaidImageExampleUrl, alt: 'SVG 配图示例' },
  html: { src: htmlImageExampleUrl, alt: 'HTML 生图示例' },
};

// 渲染生图示例入口使用的帮助图标。
function ImageExampleIcon() {
  return (
    <CircleHelpIcon aria-hidden="true" className="h-[18px] w-[18px]" />
  );
}

const DEFAULT_HTML_IMAGE_TYPES = '甘特图、进度网络图、组织架构图、泳道图、RACI 职责矩阵、风险矩阵、系统架构与拓扑图、WBS 工作分解结构图、鱼骨图、柱状图、折线图、饼图';

const defaultContentGenerationOptions: ContentGenerationOptions = {
  imageQuantity: 0,
  layoutCheck: false,
  useSingleImageLayout: true,
  useImageTextLayout: true,
  useThreeImagesLayout: true,
  useFourImagesLayout: true,
  useAiImages: false,
  maxAiImages: 6,
  useMermaidImages: true,
  maxMermaidImages: 5,
  useHtmlImages: true,
  maxHtmlImages: 10,
  htmlImageTypes: DEFAULT_HTML_IMAGE_TYPES,
  tableRequirement: 'heavy',
  enableConsistencyAudit: true,
  consistencyRepairMode: 'agent',
  enableOriginalPlanCoverageAudit: false,
  originalPlanCoverageRepairMode: 'agent',
};

function isContentTableRequirement(value: unknown): value is ContentTableRequirement {
  return tableRequirementOptions.some((option) => option.value === value);
}

function isConsistencyRepairMode(value: unknown): value is ConsistencyRepairMode {
  return consistencyRepairModeOptions.some((option) => option.value === value);
}

function isOriginalPlanCoverageRepairMode(value: unknown): value is OriginalPlanCoverageRepairMode {
  return originalPlanCoverageRepairModeOptions.some((option) => option.value === value);
}

function buildDefaultGenerationOptions(imageModelAvailable: boolean, leafCount: number): ContentGenerationOptions {
  const imageLimit = Math.max(1, leafCount);
  return {
    ...defaultContentGenerationOptions,
    useAiImages: imageModelAvailable,
    maxAiImages: Math.min(defaultContentGenerationOptions.maxAiImages, imageLimit),
    maxMermaidImages: Math.min(defaultContentGenerationOptions.maxMermaidImages, imageLimit),
    maxHtmlImages: Math.min(defaultContentGenerationOptions.maxHtmlImages, imageLimit),
  };
}

function normalizeGenerationOptions(options: ContentGenerationOptions | DraftContentGenerationOptions | undefined, imageModelAvailable: boolean, leafCount: number, isExpansionWorkflow = false): ContentGenerationOptions {
  const fallback = buildDefaultGenerationOptions(imageModelAvailable, leafCount);
  const maxAiImagesLimit = Math.max(1, leafCount);
  const requestedMaxAiImages = Number(options?.maxAiImages ?? fallback.maxAiImages);
  const requestedMaxMermaidImages = Number(options?.maxMermaidImages ?? fallback.maxMermaidImages);
  const requestedMaxHtmlImages = Number(options?.maxHtmlImages ?? fallback.maxHtmlImages);
  const tableRequirement = options?.tableRequirement;
  const requestedImageQuantity = Number(options?.imageQuantity ?? fallback.imageQuantity);
  const imageQuantity = isContentImageQuantity(requestedImageQuantity) ? requestedImageQuantity : fallback.imageQuantity;
  const imageLayoutEnabled = imageQuantity > 0;

  return {
    ...(options?.contentFramework === 'v2' ? { contentFramework: 'v2' as const } : {}),
    imageQuantity,
    layoutCheck: Boolean(options?.layoutCheck ?? fallback.layoutCheck),
    useSingleImageLayout: imageLayoutEnabled ? Boolean(options?.useSingleImageLayout ?? fallback.useSingleImageLayout) : true,
    useImageTextLayout: imageLayoutEnabled ? Boolean(options?.useImageTextLayout ?? fallback.useImageTextLayout) : true,
    useThreeImagesLayout: imageLayoutEnabled ? Boolean(options?.useThreeImagesLayout ?? fallback.useThreeImagesLayout) : true,
    useFourImagesLayout: imageLayoutEnabled ? Boolean(options?.useFourImagesLayout ?? fallback.useFourImagesLayout) : true,
    useAiImages: Boolean(options?.useAiImages ?? fallback.useAiImages) && imageModelAvailable,
    maxAiImages: Math.max(0, Math.min(Number.isFinite(requestedMaxAiImages) ? Math.round(requestedMaxAiImages) : fallback.maxAiImages, maxAiImagesLimit)),
    useMermaidImages: Boolean(options?.useMermaidImages ?? fallback.useMermaidImages),
    maxMermaidImages: Math.max(0, Math.min(Number.isFinite(requestedMaxMermaidImages) ? Math.round(requestedMaxMermaidImages) : fallback.maxMermaidImages, maxAiImagesLimit)),
    useHtmlImages: Boolean(options?.useHtmlImages ?? fallback.useHtmlImages),
    maxHtmlImages: Math.max(0, Math.min(Number.isFinite(requestedMaxHtmlImages) ? Math.round(requestedMaxHtmlImages) : fallback.maxHtmlImages, maxAiImagesLimit)),
    htmlImageTypes: String(options?.htmlImageTypes ?? fallback.htmlImageTypes),
    tableRequirement: isContentTableRequirement(tableRequirement) ? tableRequirement : fallback.tableRequirement,
    enableConsistencyAudit: Boolean(options?.enableConsistencyAudit ?? fallback.enableConsistencyAudit),
    consistencyRepairMode: isConsistencyRepairMode(options?.consistencyRepairMode) ? options.consistencyRepairMode : fallback.consistencyRepairMode,
    enableOriginalPlanCoverageAudit: isExpansionWorkflow ? Boolean(options?.enableOriginalPlanCoverageAudit ?? fallback.enableOriginalPlanCoverageAudit) : false,
    originalPlanCoverageRepairMode: isExpansionWorkflow && isOriginalPlanCoverageRepairMode(options?.originalPlanCoverageRepairMode) ? options.originalPlanCoverageRepairMode : fallback.originalPlanCoverageRepairMode,
  };
}

function buildImageLayoutPayload(options: ContentGenerationOptions): Record<string, unknown> {
  if (options.imageQuantity <= 0) return {};
  return {
    imageQuantity: options.imageQuantity,
    useSingleImageLayout: options.useSingleImageLayout,
    useImageTextLayout: options.useImageTextLayout,
    useThreeImagesLayout: options.useThreeImagesLayout,
    useFourImagesLayout: options.useFourImagesLayout,
  };
}

function collectLeafItems(items: OutlineItem[]): OutlineItem[] {
  return items.flatMap((item) => item.children?.length ? collectLeafItems(item.children) : [item]);
}

function findItem(items: OutlineItem[], id: string): OutlineItem | null {
  for (const item of items) {
    if (item.id === id) {
      return item;
    }

    if (item.children?.length) {
      const found = findItem(item.children, id);
      if (found) {
        return found;
      }
    }
  }

  return null;
}

function countWords(content: string) {
  return countReadableWords(content);
}

function getLeafContent(item: OutlineItem, sections: ContentGenerationSections) {
  return sections[item.id]?.content || item.content || '';
}

function getLeafStatus(item: OutlineItem, sections: ContentGenerationSections): ContentGenerationSectionStatus {
  const section = sections[item.id];
  if (section?.status) {
    return section.status;
  }

  return getLeafContent(item, sections).trim() ? 'success' : 'idle';
}

function getTreeStatus(item: OutlineItem, sections: ContentGenerationSections): TreeStatus {
  if (!item.children?.length) {
    return getLeafStatus(item, sections);
  }

  const childStatuses = item.children.map((child) => getTreeStatus(child, sections));
  if (childStatuses.some((status) => status === 'running')) {
    return 'running';
  }
  if (childStatuses.every((status) => status === 'success')) {
    return 'success';
  }
  if (childStatuses.some((status) => status === 'error')) {
    return 'error';
  }
  if (childStatuses.some((status) => status === 'success' || status === 'partial')) {
    return 'partial';
  }

  return 'idle';
}

function getParentStatus(childStatuses: TreeStatus[]): TreeStatus {
  if (childStatuses.some((status) => status === 'running')) return 'running';
  if (childStatuses.every((status) => status === 'success')) return 'success';
  if (childStatuses.some((status) => status === 'error')) return 'error';
  if (childStatuses.some((status) => status === 'success' || status === 'partial')) return 'partial';
  if (childStatuses.some((status) => status === 'planning')) return 'planning';
  return 'idle';
}

function buildOutlineMeta(items: OutlineItem[], sections: ContentGenerationSections, planning: boolean) {
  const meta = new Map<string, OutlineNodeMeta>();

  function visit(item: OutlineItem): OutlineNodeMeta {
    if (!item.children?.length) {
      const baseStatus = getLeafStatus(item, sections);
      const status: TreeStatus = planning && baseStatus === 'idle' ? 'planning' : baseStatus;
      const nodeMeta: OutlineNodeMeta = { status, leafCount: 1, words: countWords(getLeafContent(item, sections)) };
      meta.set(item.id, nodeMeta);
      return nodeMeta;
    }

    const children = item.children.map(visit);
    const nodeMeta = {
      status: getParentStatus(children.map((child) => child.status)),
      leafCount: children.reduce((sum, child) => sum + child.leafCount, 0),
      words: children.reduce((sum, child) => sum + child.words, 0),
    };
    meta.set(item.id, nodeMeta);
    return nodeMeta;
  }

  items.forEach(visit);
  return meta;
}

const MarkdownContent = memo(function MarkdownContent({ content, onPreviewImage }: { content: string; onPreviewImage: (src: string, alt: string) => void }) {
  return (
    <MarkdownRenderer
      imageMode="preview"
      imageClassName="markdown-clickable-image"
      renderMermaid
      onPreviewImage={onPreviewImage}
    >
      {content}
    </MarkdownRenderer>
  );
});

const SECTION_KICKER_CLASS = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';
const PAGE_BODY_CLASS = 'relative grid h-full min-h-0 flex-1 gap-4 overflow-hidden';
const COMMAND_BAR_CLASS = 'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-[18px] p-[22px_24px] max-[1100px]:grid-cols-1 max-[860px]:items-stretch';
const COMMAND_STATS_CLASS = 'flex flex-wrap justify-end gap-2 max-[860px]:justify-start [&_span]:inline-flex [&_span]:items-baseline [&_span]:gap-[5px] [&_span]:rounded-full [&_span]:border [&_span]:border-brand-subtle [&_span]:bg-brand-subtle [&_span]:px-[11px] [&_span]:py-[9px] [&_span]:text-xs [&_span]:font-extrabold [&_span]:text-ink-secondary [&_strong]:m-0 [&_strong]:block [&_strong]:text-base [&_strong]:font-bold [&_strong]:tracking-normal [&_strong]:text-brand';
const COMMAND_ACTIONS_CLASS = 'flex items-center gap-2.5';
const CONFIG_ACTION_CLASS = 'grid h-[42px] w-[42px] place-items-center rounded-lg border border-brand-subtle bg-brand-subtle text-brand hover:border-brand/30 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-5 [&_svg]:w-5 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.8] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]';
const WORKSPACE_CLASS = 'grid min-h-0 grid-cols-[360px_minmax(0,1fr)] overflow-hidden max-[1100px]:grid-cols-1';
const OUTLINE_PANEL_CLASS = 'grid min-h-0 min-w-0 grid-rows-[auto_auto_minmax(0,1fr)] border-r border-line bg-surface max-[1100px]:border-b max-[1100px]:border-r-0';
const OUTLINE_RESULT_HEAD_CLASS = 'flex items-center justify-between gap-3 border-b border-line px-5 py-[18px] [&_strong]:text-lg [&_strong]:text-ink [&_span]:text-[13px] [&_span]:text-ink-muted';
const OUTLINE_STATS_BUTTON_CLASS = 'group grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 border-0 bg-transparent p-0 text-left';
const OUTLINE_STATS_BODY_CLASS = 'grid gap-2';
const OUTLINE_LIST_CLASS = 'overflow-auto p-4 max-[1100px]:max-h-[520px]';
const READER_PANEL_CLASS = 'grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)]';
const READER_HEAD_CLASS = 'flex items-start justify-between gap-[18px] border-b border-line px-6 py-5 max-[860px]:flex-col';
const READER_HEAD_TITLE_CLASS = 'my-[7px] block text-[22px] font-bold tracking-[-0.02em] text-ink';
const READER_HEAD_DESC_CLASS = 'm-0 leading-[1.65] text-ink-secondary';
const READER_ACTIONS_CLASS = 'flex flex-none items-center gap-2.5';
const OUTLINE_ITEM_CLASS = 'relative mb-2 grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg border border-transparent bg-transparent px-3 py-3 text-left transition hover:border-brand-subtle hover:bg-surface hover:shadow-sm';
const OUTLINE_DOT_CLASS = 'h-2.5 w-2.5 rounded-full bg-control shadow-[0_0_0_5px_var(--bg-surface-subtle)]';
const OUTLINE_TEXT_CLASS = 'grid min-w-0 gap-1';
const OUTLINE_TEXT_STRONG_CLASS = 'overflow-hidden text-ellipsis whitespace-nowrap text-sm text-ink';
const OUTLINE_TEXT_SMALL_CLASS = 'overflow-hidden text-ellipsis whitespace-nowrap text-xs text-ink-muted';
const OUTLINE_EM_CLASS = 'rounded-full bg-line px-2 py-[5px] text-xs font-extrabold not-italic text-ink-muted';
const STATUS_BADGE_CLASS = 'flex-none rounded-full bg-line px-2.5 py-1.5 text-xs font-extrabold text-ink-muted transition-colors';
const STATUS_TONE_CLASS: Record<string, string> = {
  running: 'bg-brand-subtle text-brand',
  planning: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  success: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  error: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  partial: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
};
const OUTLINE_DOT_TONE_CLASS: Record<string, string> = {
  running: 'animate-[ai-pulse_1.2s_ease-in-out_infinite] bg-brand shadow-[0_0_0_5px_var(--brand-subtle)]',
  planning: 'animate-[ai-pulse_1.2s_ease-in-out_infinite] bg-[var(--status-success)] shadow-[0_0_0_5px_var(--status-success-bg)]',
  success: 'bg-[var(--status-success)] shadow-[0_0_0_5px_var(--status-success-bg)]',
  error: 'bg-[var(--status-danger)] shadow-[0_0_0_5px_var(--status-danger-bg)]',
  partial: 'bg-[var(--status-warning)] shadow-[0_0_0_5px_var(--status-warning-bg)]',
};
const IMAGE_STATUS_BASE_CLASS = 'rounded-full px-2.5 py-[5px] text-xs font-extrabold not-italic';
const IMAGE_STATUS_TONE_CLASS: Record<string, string> = {
  available: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  untested: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  unavailable: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
};
const ADJUSTMENT_STATE_BASE_CLASS = 'rounded-full bg-brand-subtle px-2 py-0.5 text-xs text-brand';
const ADJUSTMENT_STATE_TONE_CLASS: Record<string, string> = {
  success: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  error: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  paused: 'bg-[var(--status-warning-bg)] text-[var(--status-danger)]',
};
const CONFIG_ROW_CLASS = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-[18px] rounded-lg border border-line bg-surface-subtle p-4 [&_span]:grid [&_span]:gap-1.5 [&_strong]:text-[15px] [&_strong]:text-ink';
const CONFIG_NOTE_CLASS = 'col-span-full m-0 rounded-lg border border-[var(--status-warning)]/20 bg-[var(--status-warning-bg)] px-3.5 py-3 text-[13px] leading-[1.65] text-ink-secondary';
const CONFIG_CONTROL_CLASS = 'w-[110px] rounded-lg border border-line bg-surface px-3 py-2.5 text-ink';
const CONFIG_CARD_CLASS = 'fixed left-1/2 top-1/2 z-[101] grid max-h-[min(760px,calc(100vh-40px))] w-[min(920px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_minmax(0,1fr)_auto] gap-[18px] overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg';
const REGENERATE_CARD_CLASS = 'fixed left-1/2 top-1/2 z-[101] flex max-h-[min(720px,calc(100vh_-_40px))] w-[min(560px,100%)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg focus:outline-none';
const REGENERATE_HEAD_CLASS = 'grid shrink-0 gap-2 [&_h2]:m-0 [&_h2]:text-[22px] [&_h2]:font-semibold [&_h2]:tracking-[-0.02em] [&_h2]:text-ink [&_p]:m-0 [&_p]:leading-[1.7] [&_p]:text-ink-secondary';
const REGENERATE_ACTIONS_CLASS = 'flex shrink-0 flex-wrap justify-end gap-2.5';
const REGENERATE_TEXTAREA_CLASS = 'w-full resize-y rounded-lg border border-line bg-brand-subtle px-4 py-3.5 leading-[1.7] text-ink outline-none focus:border-brand/40 focus:bg-surface focus:ring-4 focus:ring-brand-subtle';
const CONFIG_LIST_CLASS = 'grid min-h-0 auto-rows-max grid-cols-2 content-start gap-3 overflow-auto pr-1 [scrollbar-gutter:stable] max-[860px]:grid-cols-1';
const CONFIG_CONTROL_ROW_CLASS = 'flex items-center gap-3';
const CONFIG_IMAGE_TITLE_CLASS = 'flex min-w-0 items-center gap-2';
const CONFIG_EXAMPLE_BUTTON_CLASS = 'grid h-6 w-6 flex-none place-items-center rounded-full border-0 bg-transparent p-0 text-ink-muted transition duration-150 hover:scale-[1.06] hover:bg-brand-subtle hover:text-brand focus-visible:scale-[1.06] focus-visible:bg-brand-subtle focus-visible:text-brand focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-brand-subtle';
const CONFIG_SWITCH_CLASS = 'relative h-7 w-12 rounded-full border border-line-strong bg-line p-0 shadow-xs transition-[background,border-color,opacity] duration-[160ms] data-[state=checked]:border-brand/30 data-[state=checked]:bg-surface data-[disabled]:cursor-not-allowed data-[disabled]:opacity-[0.48]';
const CONFIG_SWITCH_THUMB_CLASS = 'block h-[22px] w-[22px] translate-x-[3px] rounded-full bg-surface shadow-xs transition-transform duration-[160ms] data-[state=checked]:translate-x-[21px]';
const OUTPUT_CLASS = 'max-h-none min-h-0 max-[1100px]:max-h-[520px]';

function ContentEditPage({
  workflowKind,
  outlineData,
  task,
  adjustmentTask,
  documentAdjustmentEnabled = false,
  contentGenerationOptions,
  contentIllustrationPlan,
  sections,
  onContentGenerationOptionsChange,
  onContentSaved,
  onContentGenerationReset,
  onAdjustmentStateChange,
}: ContentEditPageProps) {
  const { showToast } = useToast();
  const isExpansionWorkflow = workflowKind === 'existing-plan-expansion';
  const leaves = useMemo(() => outlineData?.outline ? collectLeafItems(outlineData.outline) : [], [outlineData]);
  const [selectedItemId, setSelectedItemId] = useState('');
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [confirmRegenerateItem, setConfirmRegenerateItem] = useState<OutlineItem | null>(null);
  const [requirementItem, setRequirementItem] = useState<OutlineItem | null>(null);
  const [regenerateRequirement, setRegenerateRequirement] = useState('');
  const [generationAttachments, setGenerationAttachments] = useState<ImageAttachmentDraft[]>([]);
  const [regenerateAttachments, setRegenerateAttachments] = useState<ImageAttachmentDraft[]>([]);
  const [multimodalEnabled, setMultimodalEnabled] = useState(true);
  const [statsCollapsed, setStatsCollapsed] = useState(false);
  const [imageModelStatus, setImageModelStatus] = useState<ImageModelStatus>('untested');
  const [generationDialogOpen, setGenerationDialogOpen] = useState(false);
  const [draftGenerationOptions, setDraftGenerationOptions] = useState<DraftContentGenerationOptions>(defaultContentGenerationOptions);
  const [htmlImageTypesDialogOpen, setHtmlImageTypesDialogOpen] = useState(false);
  const [htmlImageTypesDraft, setHtmlImageTypesDraft] = useState(DEFAULT_HTML_IMAGE_TYPES);
  const [pendingMinimumWordsChoice, setPendingMinimumWordsChoice] = useState<PendingMinimumWordsChoice | null>(null);
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);
  const [wordPreviewOpen, setWordPreviewOpen] = useState(false);
  const [businessPreviewOpen, setBusinessPreviewOpen] = useState(false);
  const [pausePending, setPausePending] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormatConfig>(DEFAULT_EXPORT_FORMAT);
  const [developerMode, setDeveloperMode] = useState(false);
  const [enableAdjustmentDialogOpen, setEnableAdjustmentDialogOpen] = useState(false);
  const [enableAdjustmentSubmitting, setEnableAdjustmentSubmitting] = useState(false);
  const [adjustRequirement, setAdjustRequirement] = useState('');
  const [adjustSubmitting, setAdjustSubmitting] = useState(false);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [latestExportFailure, setLatestExportFailure] = useState<ExportFailureRecord | null>(null);
  const firstLeafId = leaves[0]?.id || '';
  const selectedItem = outlineData?.outline && selectedItemId ? findItem(outlineData.outline, selectedItemId) : null;
  const selectedIsLeaf = Boolean(selectedItem && !selectedItem.children?.length);
  const selectedIsBusinessChapter = Boolean(
    selectedItem
    && selectedIsLeaf
    && selectedItem.contentMode
    && BUSINESS_TEMPLATE_PREVIEW_MODES.has(selectedItem.contentMode),
  );
  const selectedContent = selectedItem && selectedIsLeaf ? getLeafContent(selectedItem, sections) : '';
  const previewOutline = useMemo<OutlineItem[]>(
    () => (selectedItem && selectedIsLeaf && selectedContent.trim() ? [{ ...selectedItem, content: selectedContent }] : []),
    [selectedItem, selectedIsLeaf, selectedContent],
  );
  const exportFormatPreviewStyle = useMemo<CSSProperties>(() => buildExportFormatCssVars(exportFormat), [exportFormat]);
  const running = task?.status === 'running';
  const pausing = task?.status === 'pausing' || pausePending;
  const paused = task?.status === 'paused';
  const taskFailed = task?.status === 'error';
  const taskInFlight = running || pausing;
  const phaseVisible = taskInFlight || paused || taskFailed;
  const adjustmentInFlight = adjustmentTask?.status === 'running' || adjustmentTask?.status === 'pausing';
  const adjustmentPaused = adjustmentTask?.status === 'paused';
  const adjustmentBlocks = adjustmentInFlight || adjustmentPaused;
  const taskBlocksGeneration = taskInFlight || paused || adjustmentBlocks;
  const generationStrategyLocked = paused;
  const contentStats = task?.stats?.content;
  const adjustmentStats = adjustmentTask?.stats?.adjustment;
  const adjustmentPhaseLabel = ({
    preparing: '准备调整', adjusting: 'AI 调整中', refreshing: '刷新内容',
    verifying: '复核整本导出', completed: '调整完成', error: '调整失败', paused: '已暂停',
  } as Record<string, string>)[adjustmentStats?.phase || ''] || (adjustmentInFlight ? 'AI 调整中' : '');

  useEffect(() => {
    if (!documentAdjustmentEnabled) {
      setLatestExportFailure(null);
      return;
    }
    let alive = true;
    window.yibiao?.technicalPlan.getLatestExportFailure?.()
      .then((result) => { if (alive) setLatestExportFailure(result?.failure || null); })
      .catch(() => { if (alive) setLatestExportFailure(null); });
    return () => { alive = false; };
  }, [documentAdjustmentEnabled, adjustmentTask?.task_id, adjustmentTask?.status]);

  const enableDocumentAdjustment = async () => {
    if (enableAdjustmentSubmitting) return;
    setEnableAdjustmentSubmitting(true);
    try {
      const saved = await window.yibiao?.technicalPlan.enableDocumentAdjustment?.();
      if (saved) onAdjustmentStateChange?.(saved as Partial<TechnicalPlanState>);
      setEnableAdjustmentDialogOpen(false);
      showToast('已启用 AI 调整', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启用 AI 调整失败', 'error');
    } finally {
      setEnableAdjustmentSubmitting(false);
    }
  };

  const startAdjustment = async (payload?: Record<string, unknown>) => {
    if (taskInFlight || paused) {
      showToast('正文生成任务正在运行或已暂停，请先完成后再发起 AI 调整', 'info');
      return;
    }
    const request = payload || { requirement: adjustRequirement.trim() };
    if (!payload && !String(request.requirement || '').trim()) {
      showToast('请输入调整要求', 'info');
      return;
    }
    setAdjustSubmitting(true);
    try {
      await window.yibiao?.tasks.startBidDocumentAdjustment(request);
      if (!payload) setAdjustRequirement('');
      showToast(payload?.origin === 'export' ? '导出修复任务已在后台启动' : 'AI 调整任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动 AI 调整失败', 'error');
    } finally {
      setAdjustSubmitting(false);
    }
  };

  const resetContentStage = async () => {
    if (!onContentGenerationReset || resetSubmitting) return;
    setResetSubmitting(true);
    try {
      await onContentGenerationReset();
      setResetDialogOpen(false);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重置正文阶段失败', 'error');
    } finally {
      setResetSubmitting(false);
    }
  };

  const illustrationStats = useMemo(() => {
    const stats: Record<ContentIllustrationKind, { planned: number; success: number }> = {
      html: { planned: 0, success: 0 },
      mermaid: { planned: 0, success: 0 },
      ai: { planned: 0, success: 0 },
    };

    contentIllustrationPlan?.items.forEach((item) => {
      stats[item.kind].planned += 1;
      if (item.generation?.status === 'success') {
        stats[item.kind].success += 1;
      }
    });

    return stats;
  }, [contentIllustrationPlan]);
  const illustrationPlannedTotal = illustrationKinds.reduce((sum, kind) => sum + illustrationStats[kind].planned, 0);
  const illustrationSuccessTotal = illustrationKinds.reduce((sum, kind) => sum + illustrationStats[kind].success, 0);
  const showIllustrationStats = developerMode && Boolean(contentIllustrationPlan);
  const planning = phaseVisible && contentStats?.phase === 'planning';
  const restoring = phaseVisible && contentStats?.phase === 'restoring';
  const outlineExpanding = phaseVisible && contentStats?.phase === 'outline-expanding';
  const expanding = phaseVisible && contentStats?.phase === 'expanding';
  const originalAuditing = phaseVisible && contentStats?.phase === 'original-auditing';
  const auditing = phaseVisible && contentStats?.phase === 'auditing';
  const tableCleaning = phaseVisible && contentStats?.phase === 'table-cleaning';
  const contentCorrecting = originalAuditing || auditing || tableCleaning;
  const illustrationPlanning = phaseVisible && contentStats?.phase === 'illustration-planning';
  const illustrationGenerating = phaseVisible && contentStats?.phase === 'illustration-generating';
  const outlineMeta = useMemo(() => outlineData?.outline ? buildOutlineMeta(outlineData.outline, sections, planning) : new Map<string, OutlineNodeMeta>(), [outlineData, planning, sections]);
  const contentSummary = useMemo(() => leaves.reduce((summary, item) => {
    const status = getLeafStatus(item, sections);
    return {
      completedCount: summary.completedCount + (status === 'success' ? 1 : 0),
      failedCount: summary.failedCount + (status === 'error' ? 1 : 0),
      totalWords: summary.totalWords + (outlineMeta.get(item.id)?.words || 0),
    };
  }, { completedCount: 0, failedCount: 0, totalWords: 0 }), [leaves, outlineMeta, sections]);
  const { completedCount, failedCount, totalWords } = contentSummary;
  const progress = leaves.length ? Math.round((completedCount / leaves.length) * 100) : 0;
  const planningTotal = contentStats?.planning_total || leaves.length;
  const planningCompleted = contentStats?.planning_completed || 0;
  const planningProgress = planningTotal ? Math.round((planningCompleted / planningTotal) * 100) : 0;
  const outlineExpansionTotal = contentStats?.outline_expansion_total || 3;
  const outlineExpansionCompleted = contentStats?.outline_expansion_completed || 0;
  const outlineExpansionStepTotal = contentStats?.outline_expansion_step_total || outlineExpansionTotal;
  const outlineExpansionStepCompleted = contentStats?.outline_expansion_step_total
    ? contentStats?.outline_expansion_step_completed || 0
    : outlineExpansionCompleted;
  const outlineExpansionRound = contentStats?.outline_expansion_round || Math.min(outlineExpansionCompleted + 1, outlineExpansionTotal);
  const outlineExpansionRoundTotal = contentStats?.outline_expansion_round_total || outlineExpansionTotal;
  const outlineExpansionStepLabel = contentStats?.outline_expansion_step_label || '';
  const outlineExpansionProgress = outlineExpansionStepTotal ? Math.round((outlineExpansionStepCompleted / outlineExpansionStepTotal) * 100) : 0;
  const minimumWords = contentStats?.minimum_words ?? 0;
  const maximumWords = contentStats?.maximum_words ?? 0;
  const sectionWords = contentStats?.section_words ?? 0;
  const strictSectionWords = contentStats?.strict_section_words === true;
  const wordControlTargetLabel = minimumWords > 0 && maximumWords > 0
    ? `${minimumWords}-${maximumWords}`
    : minimumWords > 0
      ? `${minimumWords}+`
      : maximumWords > 0
        ? `≤${maximumWords}`
        : '--';
  const currentWords = contentStats?.current_words ?? totalWords;
  const minimumWordsUnmet = minimumWords > 0 && currentWords < minimumWords;
  const canRetryMinimumWords = taskFailed && minimumWordsUnmet && completedCount === leaves.length;
  const canRetryContentCorrection = taskFailed
    && leaves.length > 0
    && completedCount === leaves.length
    && ['original-auditing', 'auditing', 'table-cleaning', 'illustration-planning', 'illustration-generating'].includes(String(contentStats?.phase || ''));
  const retryingIllustrationPlanning = canRetryContentCorrection && contentStats?.phase === 'illustration-planning';
  const retryingIllustrationGeneration = canRetryContentCorrection && contentStats?.phase === 'illustration-generating';
  const contentRetryTargetLabel = retryingIllustrationGeneration
    ? '图片生成'
    : retryingIllustrationPlanning
      ? '全文图片编排'
      : '内容矫正';
  const latestTaskLog = task?.logs?.[task.logs.length - 1] || '';
  const taskErrorMessage = task?.error || latestTaskLog || '正文生成任务失败';
  const wordExpansionProgress = minimumWords ? Math.min(100, Math.round((currentWords / minimumWords) * 100)) : 0;
  const auditGroupTotal = contentStats?.audit_group_total || 0;
  const auditGroupCompleted = contentStats?.audit_group_completed || 0;
  const auditConflictTotal = contentStats?.audit_conflict_total || 0;
  const auditFixTotal = contentStats?.audit_fix_total || 0;
  const auditFixCompleted = contentStats?.audit_fix_completed || 0;
  const auditFixFailed = contentStats?.audit_fix_failed || 0;
  const auditAgentMode = contentStats?.audit_repair_mode === 'agent';
  const auditAgentStepTotal = contentStats?.audit_agent_step_total || 0;
  const auditAgentStepCompleted = contentStats?.audit_agent_step_completed || 0;
  const auditAgentStepLabel = contentStats?.audit_agent_step_label || '';
  const auditAgentChangedSections = contentStats?.audit_agent_changed_sections || 0;
  const auditAgentFailedSections = contentStats?.audit_agent_failed_sections || 0;
  const auditProgress = auditAgentMode && auditAgentStepTotal
    ? Math.round((auditAgentStepCompleted / auditAgentStepTotal) * 100)
    : auditFixTotal
    ? Math.round((auditFixCompleted / auditFixTotal) * 100)
    : auditGroupTotal
      ? Math.round((auditGroupCompleted / auditGroupTotal) * 100)
      : 0;
  const tableCleanupTotal = contentStats?.table_cleanup_total || 0;
  const tableCleanupCompleted = contentStats?.table_cleanup_completed || 0;
  const tableCleanupRewritten = contentStats?.table_cleanup_rewritten || 0;
  const tableCleanupSkipped = contentStats?.table_cleanup_skipped || 0;
  const tableCleanupProgress = tableCleanupTotal ? Math.round((tableCleanupCompleted / tableCleanupTotal) * 100) : 0;
  const auditCorrectionCount = auditFixTotal
    ? `${auditFixCompleted}/${auditFixTotal}`
    : auditAgentMode && auditAgentStepTotal
      ? `${auditAgentStepCompleted}/${auditAgentStepTotal}`
      : auditGroupTotal
        ? `${auditGroupCompleted}/${auditGroupTotal}`
        : '检查中';
  const contentCorrectionProgress = tableCleaning ? tableCleanupProgress : auditProgress;
  const contentCorrectionCount = tableCleaning
    ? tableCleanupTotal ? `${tableCleanupCompleted}/${tableCleanupTotal}` : '检查中'
    : auditCorrectionCount;
  const illustrationPlanningStepTotal = contentStats?.illustration_planning_step_total || 3;
  const illustrationPlanningStepCompleted = contentStats?.illustration_planning_step_completed || 0;
  const illustrationPlanningStepLabel = contentStats?.illustration_planning_step_label || '';
  const illustrationCandidateTotal = (contentStats?.illustration_candidate_html || 0)
    + (contentStats?.illustration_candidate_mermaid || 0)
    + (contentStats?.illustration_candidate_ai || 0);
  const illustrationSelectedTotal = (contentStats?.illustration_selected_html || 0)
    + (contentStats?.illustration_selected_mermaid || 0)
    + (contentStats?.illustration_selected_ai || 0);
  const illustrationPlanningProgress = Math.round((illustrationPlanningStepCompleted / illustrationPlanningStepTotal) * 100);
  const illustrationGenerationTotal = contentStats?.illustration_generation_total || 0;
  const illustrationGenerationCompleted = contentStats?.illustration_generation_completed || 0;
  const illustrationGenerationProgress = illustrationGenerationTotal ? Math.round((illustrationGenerationCompleted / illustrationGenerationTotal) * 100) : 0;
  const illustrationGenerationStepLabel = contentStats?.illustration_generation_step_label || '';
  const illustrationGenerationCount = `HTML ${contentStats?.illustration_generation_html_completed || 0}/${contentStats?.illustration_generation_html_total || 0}，SVG ${contentStats?.illustration_generation_mermaid_completed || 0}/${contentStats?.illustration_generation_mermaid_total || 0}，AI ${contentStats?.illustration_generation_ai_completed || 0}/${contentStats?.illustration_generation_ai_total || 0}`;
  const displayProgress = planning ? planningProgress : outlineExpanding ? outlineExpansionProgress : expanding ? wordExpansionProgress : contentCorrecting ? contentCorrectionProgress : illustrationPlanning ? illustrationPlanningProgress : illustrationGenerating ? illustrationGenerationProgress : progress;
  const displayProgressLabel = planning ? '编排统计' : restoring ? '原方案还原' : outlineExpanding ? '补目录' : expanding ? '扩写进度' : contentCorrecting ? '内容矫正' : illustrationPlanning ? '图片编排' : illustrationGenerating ? '图片生成' : '生成统计';
  const displayProgressCount = planning
    ? `${planningCompleted}/${planningTotal}`
    : outlineExpanding
      ? `${outlineExpansionStepCompleted}/${outlineExpansionStepTotal}`
      : expanding
        ? `${wordExpansionProgress}%`
        : contentCorrecting
          ? contentCorrectionCount
          : illustrationPlanning
            ? `${illustrationPlanningStepCompleted}/${illustrationPlanningStepTotal}`
            : illustrationGenerating
              ? `${illustrationGenerationCompleted}/${illustrationGenerationTotal}`
            : `${completedCount}/${leaves.length}`;
  const progressPhaseLabel = planning ? '正文编排' : restoring ? '原方案还原' : outlineExpanding ? '正文补目录' : expanding ? '正文扩写' : contentCorrecting ? '内容矫正' : illustrationPlanning ? '全文图片编排' : illustrationGenerating ? '全文图片生成' : '正文生成';
  const progressTrackClass = cn(
    'relative h-2.5 overflow-hidden rounded-full bg-brand-subtle',
    planning && 'bg-[var(--status-success-bg)]',
    outlineExpanding && 'bg-[var(--status-warning-bg)]',
    contentCorrecting && 'bg-[var(--status-info-bg)]',
    (illustrationPlanning || illustrationGenerating) && 'bg-[var(--status-info-bg)]',
    taskInFlight && (planning || outlineExpanding || expanding || contentCorrecting || illustrationPlanning || illustrationGenerating)
      && "after:absolute after:inset-0 after:animate-[content-progress-sweep_1.35s_linear_infinite] after:bg-surface after:content-['']",
  );
  const progressDescription = taskFailed
    ? minimumWordsUnmet
      ? `正文扩写失败：当前 ${currentWords}/${minimumWords} 字。${taskErrorMessage}`
      : taskErrorMessage
    : planning
    ? paused ? `正文生成已暂停在编排阶段，已完成 ${planningCompleted}/${planningTotal} 个小节。` : `正在编排正文结构，已完成 ${planningCompleted}/${planningTotal} 个小节。`
    : outlineExpanding
      ? paused
        ? `正文生成已暂停在补目录阶段，第 ${outlineExpansionRound}/${outlineExpansionRoundTotal} 轮，已完成 ${outlineExpansionStepCompleted}/${outlineExpansionStepTotal} 步。${outlineExpansionStepLabel}`
        : `正在补目录，第 ${outlineExpansionRound}/${outlineExpansionRoundTotal} 轮：${outlineExpansionStepLabel || `已完成 ${outlineExpansionCompleted}/${outlineExpansionTotal} 轮`}`
      : expanding
        ? paused ? `正文生成已暂停在扩写阶段，最低字数达成 ${wordExpansionProgress}%。` : `正在扩写正文，最低字数达成 ${wordExpansionProgress}%。`
        : originalAuditing
            ? paused
              ? auditAgentMode
                ? `内容矫正已暂停在原方案覆盖 Agent 修复阶段，步骤 ${auditAgentStepCompleted}/${auditAgentStepTotal}。${auditAgentStepLabel}`
                : `内容矫正已暂停在原方案覆盖检查阶段，审计 ${auditGroupCompleted}/${auditGroupTotal} 个小节，修复 ${auditFixCompleted}/${auditFixTotal} 个小节。`
              : auditAgentMode
                ? auditAgentFailedSections
                  ? `原方案覆盖 Agent 修复未完成：${auditAgentFailedSections} 个小节需人工核对，任务将继续进入后续流程。`
                  : auditAgentStepCompleted >= auditAgentStepTotal && auditAgentChangedSections
                    ? `原方案覆盖 Agent 修复完成：已回写 ${auditAgentChangedSections} 个小节。`
                    : `正在内容矫正：${auditAgentStepLabel || 'Agent 正在检查并补回原方案内容'}，步骤 ${auditAgentStepCompleted}/${auditAgentStepTotal || 5}。`
                : auditFixTotal
                ? `正在内容矫正：补写原方案缺失内容，已完成 ${auditFixCompleted}/${auditFixTotal} 个小节${auditFixFailed ? `，${auditFixFailed} 个需人工核对` : ''}。`
                : `正在内容矫正：检查原方案覆盖情况，已完成 ${auditGroupCompleted}/${auditGroupTotal} 个小节${auditConflictTotal ? `，发现 ${auditConflictTotal} 个需核对来源段` : ''}。`
          : auditing
            ? paused
              ? auditAgentMode
                ? `内容矫正已暂停在 Agent 全文一致性修复阶段，步骤 ${auditAgentStepCompleted}/${auditAgentStepTotal}。${auditAgentStepLabel}`
                : `内容矫正已暂停在全文一致性检查阶段，审计 ${auditGroupCompleted}/${auditGroupTotal} 组，修复 ${auditFixCompleted}/${auditFixTotal} 个小节。`
              : auditAgentMode
                ? auditAgentStepCompleted >= auditAgentStepTotal && auditAgentChangedSections
                  ? `Agent 一致性修复完成：已回写 ${auditAgentChangedSections} 个小节。`
                  : `正在内容矫正：${auditAgentStepLabel || 'Agent 正在审计并修复全文'}，步骤 ${auditAgentStepCompleted}/${auditAgentStepTotal || 5}。`
                : auditFixTotal
                ? `正在内容矫正：修复一致性冲突，已完成 ${auditFixCompleted}/${auditFixTotal} 个小节${auditFixFailed ? `，${auditFixFailed} 个需人工核对` : ''}。`
                : `正在内容矫正：检查全文一致性，已完成 ${auditGroupCompleted}/${auditGroupTotal} 组${auditConflictTotal ? `，发现 ${auditConflictTotal} 个冲突小节` : ''}。`
            : tableCleaning
              ? paused
                ? `内容矫正已暂停在表格清理阶段，已处理 ${tableCleanupCompleted}/${tableCleanupTotal} 个表格。`
                : tableCleanupTotal
                  ? `正在内容矫正：将表格转换为普通文字描述，已处理 ${tableCleanupCompleted}/${tableCleanupTotal} 个表格，已转换 ${tableCleanupRewritten} 个${tableCleanupSkipped ? `，跳过 ${tableCleanupSkipped} 个` : ''}。`
                  : '正在内容矫正：检查正文中是否存在需要转换的表格。'
              : illustrationPlanning
                ? paused
                  ? `正文生成已暂停在全文图片编排阶段，步骤 ${illustrationPlanningStepCompleted}/${illustrationPlanningStepTotal}。${illustrationPlanningStepLabel}`
                  : `${illustrationPlanningStepLabel || 'Agent 正在阅读全文并编排图片'}，步骤 ${illustrationPlanningStepCompleted}/${illustrationPlanningStepTotal}${illustrationCandidateTotal ? `，候选 ${illustrationCandidateTotal} 项，保留 ${illustrationSelectedTotal} 项` : ''}。`
                : illustrationGenerating
                  ? paused
                    ? `正文生成已暂停在图片生成阶段，已完成 ${illustrationGenerationCompleted}/${illustrationGenerationTotal} 项。${illustrationGenerationCount}`
                    : `${illustrationGenerationStepLabel || '正在根据最终正文生成图片'}，已完成 ${illustrationGenerationCompleted}/${illustrationGenerationTotal} 项。${illustrationGenerationCount}`
                : pausing
                  ? '正在暂停正文生成，已发出的 AI 请求完成后会停止调度新任务。'
                  : running
                    ? latestTaskLog || '正文生成任务正在运行。'
                    : paused
                      ? '正文生成已暂停，可导出当前已完成内容或点击继续。'
                      : completedCount
                        ? `已生成 ${completedCount} 个小节，共 ${totalWords} 字。`
                        : '点击生成正文后，目录会实时显示每个小节状态。';
  const selectedStatus = selectedItem ? outlineMeta.get(selectedItem.id)?.status || 'idle' : 'idle';
  const generationButtonLabel = pausing
    ? '正在暂停中...'
    : running
      ? '暂停'
      : paused
        ? '继续'
        : canRetryContentCorrection
          ? `重试${contentRetryTargetLabel}`
          : canRetryMinimumWords
            ? '继续补足字数'
            : completedCount === leaves.length && leaves.length
              ? '重新生成正文'
              : completedCount > 0
                ? '继续生成正文'
                : '生成正文';
  const editing = Boolean(selectedItem && selectedIsLeaf && editingItemId === selectedItem.id);
  const imageModelAvailable = imageModelStatus === 'available';
  const draftDefaultImageLayoutShares = useMemo(
    () => getDefaultImageLayoutShares(draftGenerationOptions.imageQuantity),
    [draftGenerationOptions.imageQuantity],
  );
  const draftImageLayoutShares = useMemo(
    () => resolveImageLayoutShares(draftGenerationOptions),
    [draftGenerationOptions],
  );

  const handlePreviewImage = useCallback((src: string, alt: string) => setPreviewImage({ src, alt }), []);

  useEffect(() => {
    if (!outlineData?.outline?.length) {
      setSelectedItemId('');
      return;
    }

    if (!selectedItemId || !findItem(outlineData.outline, selectedItemId)) {
      setSelectedItemId(firstLeafId || outlineData.outline[0].id);
    }
  }, [firstLeafId, outlineData, selectedItemId]);

  useEffect(() => {
    window.yibiao?.config.load()
      .then((config) => {
        setDeveloperMode(Boolean(config.developer_mode));
        setImageModelStatus(config.image_model?.status || 'untested');
        setMultimodalEnabled(Boolean(config.multimodal_enabled));
        if (config.export_format) {
          setExportFormat(config.export_format);
        }
      })
      .catch((error) => console.warn('读取开发者模式失败', error));
  }, []);

  // 打开图片相关弹窗时刷新多模态开关状态（设置页可能在另一个标签页修改）。
  useEffect(() => {
    if (!requirementItem && !generationDialogOpen && !pendingMinimumWordsChoice) return;
    window.yibiao?.config.load()
      .then((config) => setMultimodalEnabled(Boolean(config.multimodal_enabled)))
      .catch(() => undefined);
  }, [requirementItem, generationDialogOpen, pendingMinimumWordsChoice]);

  useEffect(() => {
    if (task?.status !== 'running') {
      setPausePending(false);
    }
  }, [task?.status]);

  useEffect(() => {
    if (!selectedItem || selectedItem.id === editingItemId) {
      return;
    }
    setEditingItemId(null);
    setIsPreviewing(false);
    setDraftContent('');
  }, [editingItemId, selectedItem]);

  const openGenerationDialog = async () => {
    if (!outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }
    if (taskInFlight) {
      showToast('正文生成任务进行中，请暂停后再修改配置', 'info');
      return;
    }

    try {
      const config = await window.yibiao?.config.load();
      const nextStatus = config?.image_model?.status || 'untested';
      const available = nextStatus === 'available';
      setImageModelStatus(nextStatus);
      setMultimodalEnabled(Boolean(config?.multimodal_enabled));
      setDraftGenerationOptions(normalizeGenerationOptions(contentGenerationOptions, available, leaves.length, isExpansionWorkflow));
      setGenerationDialogOpen(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取生成配置失败', 'error');
    }
  };

  const saveDraftGenerationOptions = async (showSuccess: boolean, imageAvailable = imageModelAvailable) => {
    const normalizedDraftOptions = normalizeGenerationOptions(draftGenerationOptions, imageAvailable, leaves.length, isExpansionWorkflow);
    const currentOptions = contentGenerationOptions
      ? { ...defaultContentGenerationOptions, ...contentGenerationOptions }
      : normalizeGenerationOptions(undefined, imageAvailable, leaves.length, isExpansionWorkflow);
    const nextOptions = paused ? currentOptions : normalizedDraftOptions;
    await onContentGenerationOptionsChange(nextOptions);
    setDraftGenerationOptions(normalizeGenerationOptions(nextOptions, imageAvailable, leaves.length, isExpansionWorkflow));

    if (showSuccess) {
      setGenerationDialogOpen(false);
      showToast('正文生成配置已保存', 'success');
    }

    return nextOptions;
  };

  const saveGenerationOptions = async () => {
    try {
      await saveDraftGenerationOptions(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '正文生成配置保存失败', 'error');
    }
  };

  const changeImageQuantity = (value: string) => {
    const imageQuantity = Number(value);
    if (!isContentImageQuantity(imageQuantity)) return;
    setDraftGenerationOptions((prev) => ({
      ...prev,
      imageQuantity,
      ...(imageQuantity > 0
        ? {
            useSingleImageLayout: true,
            useImageTextLayout: true,
            useThreeImagesLayout: true,
            useFourImagesLayout: true,
          }
        : {}),
    }));
  };

  const toggleImageLayout = (optionKey: (typeof IMAGE_LAYOUT_OPTIONS)[number]['optionKey'], checked: boolean) => {
    setDraftGenerationOptions((prev) => ({ ...prev, [optionKey]: checked }));
  };

  // 打开 HTML 图片类型设置并建立独立草稿。
  const openHtmlImageTypesDialog = () => {
    setHtmlImageTypesDraft(draftGenerationOptions.htmlImageTypes);
    setHtmlImageTypesDialogOpen(true);
  };

  // 确认 HTML 图片类型设置并写回主配置草稿。
  const confirmHtmlImageTypes = () => {
    setDraftGenerationOptions((prev) => ({ ...prev, htmlImageTypes: htmlImageTypesDraft }));
    setHtmlImageTypesDialogOpen(false);
  };

  const shouldAskMinimumWordsChoice = () => leaves.length > 0
    && completedCount === leaves.length
    && !canRetryMinimumWords
    && minimumWords > 0
    && totalWords < minimumWords;

  const openGenerationChoiceOrDialog = async () => {
    if (!outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }
    if (taskInFlight) {
      showToast('正文生成任务进行中，请暂停后再修改配置', 'info');
      return;
    }

    try {
      const config = await window.yibiao?.config.load();
      const nextStatus = config?.image_model?.status || 'untested';
      const available = nextStatus === 'available';
      const savedOptions = normalizeGenerationOptions(contentGenerationOptions, available, leaves.length, isExpansionWorkflow);
      setImageModelStatus(nextStatus);
      setMultimodalEnabled(Boolean(config?.multimodal_enabled));
      if (shouldAskMinimumWordsChoice()) {
        setPendingMinimumWordsChoice({
          options: savedOptions,
          imageModelAvailable: available,
          config: config || null,
          currentWords: totalWords,
          minimumWords,
        });
        return;
      }

      setDraftGenerationOptions(savedOptions);
      setGenerationDialogOpen(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取生成配置失败', 'error');
    }
  };

  const pauseGeneration = async () => {
    if (!running) {
      return;
    }

    setPausePending(true);
    try {
      await window.yibiao?.tasks.pauseContentGeneration();
      showToast('正在暂停正文生成，当前 AI 请求完成后会停止调度新任务', 'info');
    } catch (error) {
      setPausePending(false);
      showToast(error instanceof Error ? error.message : '暂停正文生成失败', 'error');
    }
  };

  const resumeGeneration = async () => {
    if (!paused) {
      return;
    }

    try {
      await window.yibiao?.tasks.startContentGeneration({ resume: true });
      showToast('已继续正文生成任务', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '继续正文生成失败', 'error');
    }
  };

  const retryContentCorrection = async () => {
    if (!canRetryContentCorrection) {
      return;
    }

    try {
      await window.yibiao?.tasks.startContentGeneration({ retryContentCorrection: true });
      showToast(`${contentRetryTargetLabel}重试任务已在后台启动`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : `重试${contentRetryTargetLabel}失败`, 'error');
    }
  };

  const rerunIllustrations = async () => {
    if (!contentIllustrationPlan || taskBlocksGeneration) {
      return;
    }

    try {
      await window.yibiao?.tasks.startContentGeneration({ rerunIllustrations: true });
      showToast('仅重新配图任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动仅重新配图任务失败', 'error');
    }
  };

  const handleGenerationButtonClick = () => {
    if (running) {
      void pauseGeneration();
      return;
    }
    if (paused) {
      void resumeGeneration();
      return;
    }
    if (canRetryContentCorrection) {
      void retryContentCorrection();
      return;
    }
    if (completedCount === leaves.length && leaves.length) {
      void openGenerationChoiceOrDialog();
      return;
    }
    void openGenerationDialog();
  };

  const launchContentGeneration = async ({
    savedGenerationOptions,
    nextImageModelAvailable,
    config,
    regenerate,
    contentGenerationAction,
  }: {
    savedGenerationOptions: ContentGenerationOptions;
    nextImageModelAvailable: boolean;
    config?: ClientConfig | null;
    regenerate: boolean;
    contentGenerationAction: ContentGenerationAction;
  }) => {
    if (!outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }

    if (regenerate) {
      setEditingItemId(null);
      setIsPreviewing(false);
      setDraftContent('');
    }

    let uploadedAttachmentIds: string[] = [];
    try {
      uploadedAttachmentIds = await uploadImageAttachmentDrafts(generationAttachments);
      await window.yibiao?.tasks.startContentGeneration({
        regenerate,
        ...(uploadedAttachmentIds.length ? { imageAttachmentIds: uploadedAttachmentIds } : {}),
        generationOptions: {
          contentFramework: savedGenerationOptions.contentFramework,
          ...buildImageLayoutPayload(savedGenerationOptions),
          layoutCheck: savedGenerationOptions.layoutCheck,
          useAiImages: nextImageModelAvailable && savedGenerationOptions.useAiImages,
          maxAiImages: savedGenerationOptions.maxAiImages,
          useMermaidImages: savedGenerationOptions.useMermaidImages,
          maxMermaidImages: savedGenerationOptions.maxMermaidImages,
          useHtmlImages: savedGenerationOptions.useHtmlImages,
          maxHtmlImages: savedGenerationOptions.maxHtmlImages,
          htmlImageTypes: savedGenerationOptions.htmlImageTypes,
          tableRequirement: savedGenerationOptions.tableRequirement,
          enableConsistencyAudit: savedGenerationOptions.enableConsistencyAudit,
          consistencyRepairMode: savedGenerationOptions.consistencyRepairMode,
          enableOriginalPlanCoverageAudit: isExpansionWorkflow && savedGenerationOptions.enableOriginalPlanCoverageAudit,
          originalPlanCoverageRepairMode: isExpansionWorkflow ? savedGenerationOptions.originalPlanCoverageRepairMode : undefined,
        },
      });
      setGenerationAttachments([]);
    } catch (error) {
      await releaseImageAttachments(uploadedAttachmentIds);
      throw error;
    }
    setGenerationDialogOpen(false);
    setPendingMinimumWordsChoice(null);
    showToast(contentGenerationAction === 'retry_minimum_words' ? '正文补足字数任务已在后台启动' : regenerate ? '正文重新生成任务已在后台启动' : '正文生成任务已在后台启动', 'success');
  };

  const startGeneration = async () => {
    if (!outlineData?.outline?.length) {
      showToast('请先生成目录', 'info');
      return;
    }

    try {
      const config = await window.yibiao?.config.load();
      const nextImageModelStatus = config?.image_model?.status || 'untested';
      const nextImageModelAvailable = nextImageModelStatus === 'available';
      setImageModelStatus(nextImageModelStatus);
      setMultimodalEnabled(Boolean(config?.multimodal_enabled));
      const savedGenerationOptions = await saveDraftGenerationOptions(false, nextImageModelAvailable);
      if (shouldAskMinimumWordsChoice()) {
        setPendingMinimumWordsChoice({
          options: savedGenerationOptions,
          imageModelAvailable: nextImageModelAvailable,
          config: config || null,
          currentWords: totalWords,
          minimumWords,
        });
        setGenerationDialogOpen(false);
        return;
      }

      const regenerate = leaves.length > 0 && completedCount === leaves.length && !canRetryMinimumWords;
      const contentGenerationAction: ContentGenerationAction = canRetryMinimumWords
        ? 'retry_minimum_words'
        : regenerate
          ? 'regenerate'
          : completedCount > 0
            ? 'continue'
            : 'start';
      await launchContentGeneration({ savedGenerationOptions, nextImageModelAvailable, config, regenerate, contentGenerationAction });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动正文生成任务失败', 'error');
    }
  };

  const continueMinimumWordsExpansion = async () => {
    if (!pendingMinimumWordsChoice) {
      return;
    }

    try {
      await launchContentGeneration({
        savedGenerationOptions: pendingMinimumWordsChoice.options,
        nextImageModelAvailable: pendingMinimumWordsChoice.imageModelAvailable,
        config: pendingMinimumWordsChoice.config,
        regenerate: false,
        contentGenerationAction: 'retry_minimum_words',
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动正文补足字数任务失败', 'error');
    }
  };

  const regenerateAfterMinimumWordsChoice = async () => {
    if (!pendingMinimumWordsChoice) {
      return;
    }

    try {
      await launchContentGeneration({
        savedGenerationOptions: pendingMinimumWordsChoice.options,
        nextImageModelAvailable: pendingMinimumWordsChoice.imageModelAvailable,
        config: pendingMinimumWordsChoice.config,
        regenerate: true,
        contentGenerationAction: 'regenerate',
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动正文重新生成任务失败', 'error');
    }
  };

  const startSectionRegeneration = async () => {
    if (!outlineData?.outline?.length || !requirementItem) {
      return;
    }

    try {
      const config = await window.yibiao?.config.load();
      const nextImageModelStatus = config?.image_model?.status || 'untested';
      const nextImageModelAvailable = nextImageModelStatus === 'available';
      const savedGenerationOptions = normalizeGenerationOptions(contentGenerationOptions, nextImageModelAvailable, leaves.length, isExpansionWorkflow);
      setImageModelStatus(nextImageModelStatus);
      setMultimodalEnabled(Boolean(config?.multimodal_enabled));
      // 已启用 AI 调整：小节修改交给调整任务（目录/正文由 Agent 改工作区文件后同步）。
      if (documentAdjustmentEnabled) {
        await window.yibiao?.tasks.startBidDocumentAdjustment({
          sectionIds: [requirementItem.id],
          requirement: regenerateRequirement,
        });
        setSelectedItemId(requirementItem.id);
        setRequirementItem(null);
        setRegenerateRequirement('');
        showToast('小节修改已交给 AI 调整，正在后台处理', 'success');
        return;
      }
      let uploadedAttachmentIds: string[] = [];
      try {
        uploadedAttachmentIds = await uploadImageAttachmentDrafts(regenerateAttachments);
        await window.yibiao?.tasks.startContentGeneration({
          regenerate: true,
          targetItemId: requirementItem.id,
          requirement: regenerateRequirement,
          ...(uploadedAttachmentIds.length ? { imageAttachmentIds: uploadedAttachmentIds } : {}),
          generationOptions: {
            contentFramework: savedGenerationOptions.contentFramework,
            ...buildImageLayoutPayload(savedGenerationOptions),
            layoutCheck: savedGenerationOptions.layoutCheck,
            useAiImages: nextImageModelAvailable && savedGenerationOptions.useAiImages,
            maxAiImages: savedGenerationOptions.maxAiImages,
            useMermaidImages: savedGenerationOptions.useMermaidImages,
            maxMermaidImages: savedGenerationOptions.maxMermaidImages,
            useHtmlImages: savedGenerationOptions.useHtmlImages,
            maxHtmlImages: savedGenerationOptions.maxHtmlImages,
            htmlImageTypes: savedGenerationOptions.htmlImageTypes,
            tableRequirement: savedGenerationOptions.tableRequirement,
            enableConsistencyAudit: savedGenerationOptions.enableConsistencyAudit,
            consistencyRepairMode: savedGenerationOptions.consistencyRepairMode,
            enableOriginalPlanCoverageAudit: isExpansionWorkflow && savedGenerationOptions.enableOriginalPlanCoverageAudit,
            originalPlanCoverageRepairMode: isExpansionWorkflow ? 'normal' : undefined,
          },
        });
        setRegenerateAttachments([]);
      } catch (error) {
        await releaseImageAttachments(uploadedAttachmentIds);
        throw error;
      }
      setSelectedItemId(requirementItem.id);
      setRequirementItem(null);
      setRegenerateRequirement('');
      showToast('小节重新生成任务已在后台启动', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动小节重新生成失败', 'error');
    }
  };

  const startEditingContent = () => {
    if (documentAdjustmentEnabled) {
      showToast('已启用 AI 调整，正文修改请通过 AI 调整完成；如需手动编辑，请先重置正文阶段', 'info');
      return;
    }
    if (taskBlocksGeneration) {
      showToast('请先完成当前正文生成任务，再编辑正文', 'info');
      return;
    }

    if (!selectedItem || !selectedIsLeaf) {
      showToast('请选择一个叶子小节后再编辑正文', 'info');
      return;
    }

    setEditingItemId(selectedItem.id);
    setIsPreviewing(false);
    setDraftContent(selectedContent);
  };

  const togglePreview = () => {
    setIsPreviewing((prev) => !prev);
  };

  const cancelEditingContent = () => {
    setEditingItemId(null);
    setIsPreviewing(false);
    setDraftContent('');
  };

  const saveEditingContent = async () => {
    if (taskBlocksGeneration) {
      showToast('当前正文生成任务正在运行或已暂停，暂不能保存正文', 'info');
      return;
    }

    if (!selectedItem || !selectedIsLeaf || !outlineData?.outline?.length) {
      return;
    }

    try {
      await onContentSaved(selectedItem, draftContent);
      setEditingItemId(null);
      setIsPreviewing(false);
      showToast('正文已保存', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '正文保存失败', 'error');
    }
  };

  const renderTree = (items: OutlineItem[], level = 0): ReactNode => items.map((item) => {
    const meta = outlineMeta.get(item.id);
    const status = meta?.status || 'idle';
    const isLeaf = !item.children?.length;
    const leafCount = meta?.leafCount || 0;
    const words = meta?.words || 0;

    return (
      <div
        className="ml-[calc(var(--content-level)*4px)]"
        key={item.id}
        style={{ '--content-level': Math.min(level, 4) } as CSSProperties}
      >
        <button
          type="button"
          className={cn(
            OUTLINE_ITEM_CLASS,
            selectedItemId === item.id && 'border-brand-subtle bg-surface shadow-sm',
          )}
          onClick={() => setSelectedItemId(item.id)}
        >
          <span className={cn(OUTLINE_DOT_CLASS, OUTLINE_DOT_TONE_CLASS[status])} aria-hidden="true" />
          <span className={OUTLINE_TEXT_CLASS}>
            <strong className={OUTLINE_TEXT_STRONG_CLASS}>{formatOutlineTitle(item.id, item.title, exportFormat.headings[Math.min(item.id.split('.').length - 1, 5)])}</strong>
            <small className={OUTLINE_TEXT_SMALL_CLASS}>{isLeaf ? `${statusLabels[status]} · ${words} 字` : `${statusLabels[status]} · ${leafCount} 个小节 · ${words} 字`}</small>
          </span>
          {isLeaf && (status === 'success' || status === 'error') ? (
            <Popover.Root
              open={confirmRegenerateItem?.id === item.id}
              onOpenChange={(open) => setConfirmRegenerateItem(open ? item : null)}
            >
              <Popover.Trigger asChild>
                <em
                  className={cn(OUTLINE_EM_CLASS, STATUS_TONE_CLASS[status], 'cursor-pointer hover:bg-surface hover:text-ink')}
                  onClick={(event) => {
                    event.stopPropagation();
                  }}
                >{statusLabels[status]}</em>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content className="z-[100] grid w-max max-w-[240px] gap-2 rounded-[10px] border border-brand-subtle bg-surface p-3 shadow-sm" side="top" align="end" sideOffset={8}>
                  <strong className="text-[13px] text-ink">重新生成此小节？</strong>
                  <span className="text-xs text-ink-secondary">{status === 'error' ? '将重新尝试生成失败的小节。' : '将覆盖当前正文内容。'}</span>
                  <div className="flex justify-end gap-2">
                    <Button
                      size="sm"
                      disabled={taskBlocksGeneration}
                      onClick={() => {
                        setRequirementItem(item);
                        setRegenerateRequirement('');
                        setConfirmRegenerateItem(null);
                      }}
                    >是</Button>
                    <Popover.Close asChild>
                      <Button variant="secondary" size="sm">否</Button>
                    </Popover.Close>
                  </div>
                  <Popover.Arrow className="fill-ink stroke-brand-subtle stroke-[1px]" />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          ) : (
            <em className={cn(OUTLINE_EM_CLASS, STATUS_TONE_CLASS[status])}>{statusLabels[status]}</em>
          )}
        </button>
        {item.children?.length ? renderTree(item.children, level + 1) : null}
      </div>
    );
  });

  if (!outlineData?.outline?.length) {
    return (
      <div className={cn(PAGE_BODY_CLASS, 'grid-rows-[auto_minmax(0,1fr)]')}>
        <section className="markdown-empty-state min-h-0">
          <strong>暂无目录</strong>
          <p>请先在目录生成步骤完成技术方案目录，再进入正文生成。</p>
        </section>
      </div>
    );
  }

  return (
    <div className={cn(PAGE_BODY_CLASS, showIllustrationStats ? 'grid-rows-[auto_auto_minmax(0,1fr)]' : 'grid-rows-[auto_minmax(0,1fr)]')}>
      <Card className={COMMAND_BAR_CLASS}>
        <div>
          <span className={SECTION_KICKER_CLASS}>STEP 05</span>
          <strong className="mb-[5px] mt-[7px] block text-2xl font-bold tracking-[-0.025em] text-ink">正文生成</strong>
          <p className="m-0 text-ink-secondary">按目录叶子小节并发生成技术方案正文，页面切换不会中断后台任务。</p>
        </div>
        <div className={COMMAND_STATS_CLASS} aria-label="正文生成统计">
          <span><strong>{leaves.length}</strong> 个小节</span>
          <span><strong>{completedCount}</strong> 已生成</span>
          <span><strong>{totalWords}</strong> 字</span>
          {(minimumWords > 0 || maximumWords > 0 || sectionWords > 0) && (
            <span>
              <strong>{wordControlTargetLabel}</strong>
              字数目标{sectionWords ? ` · 小节${sectionWords}${strictSectionWords ? '强控' : ''}` : ''}
            </span>
          )}
        </div>
        <div className={COMMAND_ACTIONS_CLASS}>
          <button
            type="button"
            className={CONFIG_ACTION_CLASS}
            onClick={openGenerationDialog}
            disabled={taskInFlight || !leaves.length}
            aria-label="打开正文生成配置"
            title="正文生成配置"
          >
            <SettingsIcon aria-hidden="true" />
          </button>
          {!documentAdjustmentEnabled && (
            <Button
              variant="secondary"
              size="lg"
              onClick={() => setEnableAdjustmentDialogOpen(true)}
              disabled={taskBlocksGeneration || adjustmentInFlight}
              title="启用后目录与正文通过 AI 调整修改；手动修改需先重置正文阶段"
            >启用 AI 调整</Button>
          )}
          <Button size="lg" onClick={handleGenerationButtonClick} disabled={pausing || !leaves.length}>
            {generationButtonLabel}
          </Button>
        </div>
      </Card>

      {documentAdjustmentEnabled && (
        <section className="mx-6 mb-4 flex flex-col gap-2.5 rounded-lg border border-line bg-surface-subtle px-4 py-3.5" aria-label="正文 AI 调整">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <strong className="text-sm font-bold">AI 调整</strong>
              <span className={cn(ADJUSTMENT_STATE_BASE_CLASS, ADJUSTMENT_STATE_TONE_CLASS[adjustmentTask?.status || 'idle'])}>
                {adjustmentInFlight ? adjustmentPhaseLabel || '调整中' : adjustmentPaused ? '已暂停' : adjustmentTask?.status === 'error' ? '调整失败' : adjustmentTask?.status === 'success' ? '上次调整完成' : '待输入要求'}
              </span>
            </div>
            <Button
              variant="secondary"
              size="lg"
              onClick={() => setResetDialogOpen(true)}
              disabled={resetSubmitting || adjustmentInFlight}
              title="重置正文阶段并恢复手动修改模式"
            >{resetSubmitting ? '正在重置...' : '重置正文阶段'}</Button>
          </div>
          <p className="m-0 text-xs text-ink-secondary">
            已启用 AI 调整：输入要求后由 Agent 修改目录与正文并同步状态；手动编辑已关闭，如需手动修改请重置正文阶段（会清空已生成正文）。启用状态与新目录/正文状态会持久化。
          </p>
          <div>
            <textarea
              className="min-h-[72px] w-full resize-y rounded-lg border border-brand bg-surface px-2.5 py-2 text-ink"
              value={adjustRequirement}
              onChange={(event) => setAdjustRequirement(event.target.value)}
              placeholder="输入调整要求，例如：第 2 章补充实施组织与进度保证措施；删除重复的概况段落；新增小节 3.4 质量保证体系。"
              disabled={adjustmentInFlight}
              rows={3}
            />
            <div className="mt-2 flex gap-2">
              <Button
                size="lg"
                onClick={() => void startAdjustment()}
                disabled={adjustSubmitting || adjustmentInFlight || adjustmentPaused || !adjustRequirement.trim() || taskInFlight || paused}
              >{adjustSubmitting ? '正在提交...' : '提交 AI 调整'}</Button>
              {adjustmentPaused && (
                <Button
                  variant="secondary"
                  size="lg"
                  onClick={() => void startAdjustment({ resume: true })}
                  disabled={adjustSubmitting || taskInFlight || paused}
                >继续上次调整</Button>
              )}
            </div>
          </div>
          {latestExportFailure && !adjustmentInFlight && (
            <div className="flex items-center justify-between gap-3 rounded-lg bg-[var(--status-warning-bg)] px-2.5 py-2 text-xs text-[var(--status-danger)]">
              <span>最近一次导出失败（{new Date(latestExportFailure.at).toLocaleString()}）：{latestExportFailure.errors?.[0]?.message || '未知错误'}</span>
              <Button
                variant="secondary"
                size="lg"
                onClick={() => void startAdjustment({ origin: 'export', failureId: latestExportFailure.id })}
                disabled={adjustSubmitting || taskBlocksGeneration || taskInFlight || paused}
              >AI 修复导出失败</Button>
            </div>
          )}
          {adjustmentTask && (
            <div className="flex flex-col gap-1.5 text-xs text-brand">
              {adjustmentStats?.summary && <p className="m-0"><strong>调整说明：</strong>{adjustmentStats.summary}</p>}
              {adjustmentStats?.export_verified && <p className="m-0">已按原导出配置完成整本导出验收。</p>}
              {adjustmentStats?.changed_node_ids?.length ? <p className="m-0">本次涉及 {adjustmentStats.changed_node_ids.length} 个小节。</p> : null}
              {adjustmentTask.status === 'error' && <p role="alert" className="m-0 text-[var(--status-danger)]">{adjustmentTask.error}</p>}
              <details>
                <summary>查看任务日志（{adjustmentTask.logs?.length || 0}）</summary>
                <pre className="mb-0 mt-1.5 max-h-[180px] overflow-auto whitespace-pre-wrap rounded-lg bg-brand px-2.5 py-2 text-[11px] text-brand-subtle">{[...(adjustmentTask.logs || [])].slice(-12).join('\n')}</pre>
              </details>
            </div>
          )}
        </section>
      )}

      {showIllustrationStats && (
        <aside className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-xs font-extrabold text-ink-secondary shadow-sm" aria-label="开发者配图统计">
          <div className="mr-0.5 flex items-baseline gap-2">
            <strong className="text-ink">配图统计</strong>
            <span className="text-ink-muted">共编排 <b className="text-[13px] text-[var(--status-success)]">{illustrationPlannedTotal}</b>，成功 <b className="text-[13px] text-[var(--status-success)]">{illustrationSuccessTotal}</b></span>
          </div>
          {illustrationKinds.map((kind) => (
            <span className="inline-flex items-baseline gap-[5px] rounded-full border border-brand-subtle bg-brand-subtle px-[9px] py-1.5" key={kind}>
              <strong className="text-ink">{illustrationKindLabels[kind]}</strong>
              编排 <b className="text-[13px] text-[var(--status-success)]">{illustrationStats[kind].planned}</b>
              成功 <b className="text-[13px] text-[var(--status-success)]">{illustrationStats[kind].success}</b>
            </span>
          ))}
          <Button
            variant="secondary"
            size="sm"
            className="ml-auto"
            disabled={taskBlocksGeneration}
            onClick={() => void rerunIllustrations()}
          >仅重新配图</Button>
        </aside>
      )}

      <Card className={WORKSPACE_CLASS}>
        <aside className={OUTLINE_PANEL_CLASS}>
          <div className={OUTLINE_RESULT_HEAD_CLASS}>
            <strong>标书目录</strong>
            <span>{leaves.length} 个小节</span>
          </div>
          <div className={cn('grid border-b border-line px-3.5 py-3', statsCollapsed ? 'gap-0' : 'gap-2.5')}>
            <button type="button" className={OUTLINE_STATS_BUTTON_CLASS} onClick={() => setStatsCollapsed((prev) => !prev)} aria-expanded={!statsCollapsed}>
              <span className="text-[13px] font-extrabold text-ink-secondary">{displayProgressLabel}</span>
              <strong className="text-sm font-bold text-brand">{displayProgressCount}</strong>
              <em className="rounded-full bg-line px-2 py-1 text-xs font-extrabold not-italic text-ink-muted group-hover:bg-brand-subtle group-hover:text-brand">{statsCollapsed ? '展开' : '折叠'}</em>
            </button>
            {!statsCollapsed && (
              <div className={OUTLINE_STATS_BODY_CLASS}>
                <div className={progressTrackClass} aria-label={`${progressPhaseLabel}进度 ${displayProgress}%`}>
                  <span className="block h-full rounded-[inherit] bg-surface transition-[width] duration-[180ms]" style={{ width: `${displayProgress}%` }} />
                </div>
                <p className="m-0 text-xs leading-[1.55] text-ink-muted">{progressDescription}</p>
                {failedCount > 0 && <small className="m-0 text-xs font-extrabold leading-[1.55] text-[var(--status-danger)]">失败 {failedCount} 个小节</small>}
              </div>
            )}
          </div>
          <div className={OUTLINE_LIST_CLASS}>
            {renderTree(outlineData.outline)}
          </div>
        </aside>

        <article className={READER_PANEL_CLASS}>
          <div className={READER_HEAD_CLASS}>
            <div>
              <span className={SECTION_KICKER_CLASS}>正文内容</span>
              <strong className={READER_HEAD_TITLE_CLASS}>{selectedItem ? `${selectedItem.id} ${selectedItem.title}` : '选择小节'}</strong>
              <p className={READER_HEAD_DESC_CLASS}>{selectedItem?.description || '选择左侧目录项查看生成正文。'}</p>
            </div>
            <div className={READER_ACTIONS_CLASS}>
              <span className={cn(STATUS_BADGE_CLASS, STATUS_TONE_CLASS[selectedStatus])}>{statusLabels[selectedStatus]}</span>
              <Button variant="secondary" size="lg" onClick={() => setWordPreviewOpen(true)} disabled={!previewOutline.length}>Word 预览</Button>
              {selectedIsBusinessChapter && (
                <Button variant="secondary" size="lg" onClick={() => setBusinessPreviewOpen(true)} disabled={!selectedItem?.id}>
                  商务 Word 预览
                </Button>
              )}
              {editing ? (
                <>
                  <Button variant={isPreviewing ? 'secondary' : 'primary'} size="lg" onClick={togglePreview}>
                    {isPreviewing ? '编辑' : '预览'}
                  </Button>
                  <Button size="lg" onClick={saveEditingContent} disabled={taskBlocksGeneration}>保存</Button>
                  <Button variant="secondary" size="lg" onClick={cancelEditingContent}>取消</Button>
                </>
              ) : (
                <Button variant="secondary" size="lg" onClick={startEditingContent} disabled={!selectedItem || !selectedIsLeaf || taskBlocksGeneration || documentAdjustmentEnabled} title={documentAdjustmentEnabled ? '已启用 AI 调整，请通过 AI 调整修改；重置正文阶段后可手动编辑' : undefined}>编辑</Button>
              )}
            </div>
          </div>

          {selectedItem && selectedIsLeaf && editing && !isPreviewing ? (
            <MarkdownEditor
              value={draftContent}
              onChange={setDraftContent}
              placeholder="输入 Markdown 正文..."
              disabled={taskBlocksGeneration}
            />
          ) : selectedItem && selectedIsLeaf && editing && isPreviewing ? (
            <MarkdownFullscreenViewer className={cn('markdown-viewer export-format-preview', OUTPUT_CLASS)} style={exportFormatPreviewStyle} title="正文预览全屏查看">
              {draftContent.trim() ? (
                <MarkdownContent content={draftContent} onPreviewImage={handlePreviewImage} />
              ) : (
                <p className="content-editor-empty">暂无预览内容</p>
              )}
            </MarkdownFullscreenViewer>
          ) : selectedItem && selectedIsLeaf && selectedContent.trim() ? (
            <MarkdownFullscreenViewer className={cn('markdown-viewer export-format-preview', OUTPUT_CLASS)} style={exportFormatPreviewStyle} title={`${selectedItem.id} ${selectedItem.title}全屏查看`}>
              <MarkdownContent content={selectedContent} onPreviewImage={handlePreviewImage} />
            </MarkdownFullscreenViewer>
          ) : selectedItem && selectedIsLeaf ? (
            <div className="markdown-empty-state min-h-0">
              <strong>{getLeafStatus(selectedItem, sections) === 'error' ? sections[selectedItem.id]?.error || '正文生成失败' : '正文待生成'}</strong>
              <p>{taskInFlight ? '如果该小节正在生成，模型返回内容后会实时显示在这里。' : paused ? '任务已暂停，可先导出当前内容或点击继续。' : '点击生成正文后，后台会按目录小节生成内容。'}</p>
            </div>
          ) : (
            <div className="markdown-empty-state min-h-0">
              <strong>当前是目录分组</strong>
              <p>该目录下包含 {selectedItem?.children ? collectLeafItems(selectedItem.children).length : 0} 个小节，请选择叶子小节查看具体正文。</p>
            </div>
          )}
        </article>
      </Card>

      <Dialog.Root
        open={generationDialogOpen}
        onOpenChange={(open) => {
          setGenerationDialogOpen(open);
          if (!open) {
            setHtmlImageTypesDialogOpen(false);
            setGenerationAttachments([]);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={CONFIG_CARD_CLASS} aria-describedby={undefined}>
            <div className={REGENERATE_HEAD_CLASS}>
              <Dialog.Title>正文生成配置</Dialog.Title>
            </div>
            <div className={CONFIG_LIST_CLASS}>
              <label className={CONFIG_ROW_CLASS}>
                <span>
                  <strong>正文框架</strong>
                </span>
                <Select
                  className={CONFIG_CONTROL_CLASS}
                  value={draftGenerationOptions.contentFramework || 'legacy'}
                  disabled={generationStrategyLocked}
                  onChange={(event) => setDraftGenerationOptions((prev) => ({
                    ...prev,
                    contentFramework: event.target.value === 'v2' ? 'v2' : undefined,
                    layoutCheck: event.target.value === 'v2' ? prev.layoutCheck : false,
                  }))}
                >
                  <option value="legacy">标准（兼容旧流程）</option>
                  <option value="v2">v2 框架（实验：调度/专用模式）</option>
                </Select>
              </label>
              <div className={CONFIG_NOTE_CLASS}>
                v2 框架启用声明式调度、商务表专用生成（rule-page / priced-boq 等）、一致性审计与格式自检；遇到已有方案扩写、字数控制、局部重生成、Agent 一致性修复或非 heavy 表格需求时会自动回退标准流程。默认保持标准流程。
              </div>
              {draftGenerationOptions.contentFramework === 'v2' && (
                <>
                  <label className={CONFIG_ROW_CLASS}>
                    <span><strong>Word 留白检测</strong></span>
                    <Switch.Root
                      className={CONFIG_SWITCH_CLASS}
                      checked={draftGenerationOptions.layoutCheck}
                      disabled={generationStrategyLocked}
                      onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, layoutCheck: checked }))}
                      aria-label="是否启用 Word 留白检测"
                    >
                      <Switch.Thumb className={CONFIG_SWITCH_THUMB_CLASS} />
                    </Switch.Root>
                  </label>
                  <div className={CONFIG_NOTE_CLASS}>
                    开启后会在 v2 生成末尾按当前导出格式试导出 DOCX 并检测页栏留白；对图片前留白自动补写一段过渡文字后重新导出复查，结果写入任务统计与日志，补写失败不阻断导出。
                  </div>
                </>
              )}
              <label className={CONFIG_ROW_CLASS}>
                <span>
                  <strong>表格需求</strong>
                </span>
                <Select
                  className={CONFIG_CONTROL_CLASS}
                  value={draftGenerationOptions.tableRequirement}
                  disabled={generationStrategyLocked}
                  onChange={(event) => setDraftGenerationOptions((prev) => ({ ...prev, tableRequirement: event.target.value as ContentTableRequirement }))}
                >
                  {tableRequirementOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
                </Select>
              </label>
              <div className={CONFIG_NOTE_CLASS}>
                全文字数、最多字数和每小节字数由 STEP 03「目录生成配置」统一控制；如需调整，请回到 STEP 03 修改并重新生成目录后再生成正文。
              </div>
              <label className={CONFIG_ROW_CLASS}>
                <span>
                  <strong>全文一致性审计</strong>
                </span>
                <Switch.Root
                  className={CONFIG_SWITCH_CLASS}
                  checked={draftGenerationOptions.enableConsistencyAudit}
                  disabled={generationStrategyLocked}
                  onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, enableConsistencyAudit: checked }))}
                  aria-label="是否启用全文一致性审计"
                >
                  <Switch.Thumb className={CONFIG_SWITCH_THUMB_CLASS} />
                </Switch.Root>
              </label>
              {draftGenerationOptions.enableConsistencyAudit && (
                <label className={CONFIG_ROW_CLASS}>
                  <span>
                    <strong>一致性修复方式</strong>
                  </span>
                  <Select
                    className={CONFIG_CONTROL_CLASS}
                    value={draftGenerationOptions.consistencyRepairMode}
                    disabled={generationStrategyLocked}
                    onChange={(event) => setDraftGenerationOptions((prev) => ({ ...prev, consistencyRepairMode: event.target.value as ConsistencyRepairMode }))}
                  >
                    {consistencyRepairModeOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
                  </Select>
                </label>
              )}
              {isExpansionWorkflow && (
                <>
                  <label className={CONFIG_ROW_CLASS}>
                    <span>
                      <strong>原方案覆盖审计</strong>
                    </span>
                    <Switch.Root
                      className={CONFIG_SWITCH_CLASS}
                      checked={draftGenerationOptions.enableOriginalPlanCoverageAudit}
                      disabled={generationStrategyLocked}
                      onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, enableOriginalPlanCoverageAudit: checked }))}
                      aria-label="是否启用原方案覆盖审计"
                    >
                      <Switch.Thumb className={CONFIG_SWITCH_THUMB_CLASS} />
                    </Switch.Root>
                  </label>
                  {draftGenerationOptions.enableOriginalPlanCoverageAudit && (
                    <label className={CONFIG_ROW_CLASS}>
                      <span>
                        <strong>原方案覆盖修复方式</strong>
                      </span>
                      <Select
                        className={CONFIG_CONTROL_CLASS}
                        value={draftGenerationOptions.originalPlanCoverageRepairMode}
                        disabled={generationStrategyLocked}
                        onChange={(event) => setDraftGenerationOptions((prev) => ({ ...prev, originalPlanCoverageRepairMode: event.target.value as OriginalPlanCoverageRepairMode }))}
                      >
                        {originalPlanCoverageRepairModeOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
                      </Select>
                    </label>
                  )}
                </>
              )}
              <div className={CONFIG_ROW_CLASS}>
                <div className={CONFIG_IMAGE_TITLE_CLASS}>
                  <strong>使用 AI 生图</strong>
                  <button
                    type="button"
                    className={CONFIG_EXAMPLE_BUTTON_CLASS}
                    onClick={() => setPreviewImage(imageGenerationExamples.ai)}
                    aria-label="查看 AI 生图示例"
                    title="查看 AI 生图示例"
                  >
                    <ImageExampleIcon />
                  </button>
                </div>
                <div className={CONFIG_CONTROL_ROW_CLASS}>
                  <em className={cn(IMAGE_STATUS_BASE_CLASS, IMAGE_STATUS_TONE_CLASS[imageModelStatus])}>{imageModelStatusLabels[imageModelStatus]}</em>
                  <Switch.Root
                    className={CONFIG_SWITCH_CLASS}
                    checked={draftGenerationOptions.useAiImages && imageModelAvailable}
                    disabled={generationStrategyLocked || !imageModelAvailable}
                    onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, useAiImages: checked }))}
                    aria-label="是否使用 AI 生图"
                  >
                    <Switch.Thumb className={CONFIG_SWITCH_THUMB_CLASS} />
                  </Switch.Root>
                </div>
              </div>
              {draftGenerationOptions.useAiImages && imageModelAvailable && (
                <label className={CONFIG_ROW_CLASS}>
                  <span><strong>AI 生图上限</strong></span>
                  <input
                    type="number"
                    className={CONFIG_CONTROL_CLASS}
                    min="0"
                    max={Math.max(1, leaves.length)}
                    value={draftGenerationOptions.maxAiImages}
                    disabled={generationStrategyLocked}
                    onChange={(event) => setDraftGenerationOptions((prev) => ({
                      ...prev,
                      maxAiImages: Math.max(0, Math.min(Number(event.target.value) || 0, Math.max(1, leaves.length))),
                    }))}
                  />
                </label>
              )}
              <div className={CONFIG_ROW_CLASS}>
                <div className={CONFIG_IMAGE_TITLE_CLASS}>
                  <strong>自动配图（SVG）</strong>
                  <button
                    type="button"
                    className={CONFIG_EXAMPLE_BUTTON_CLASS}
                    onClick={() => setPreviewImage(imageGenerationExamples.mermaid)}
                    aria-label="查看 SVG 配图示例"
                    title="查看 SVG 配图示例"
                  >
                    <ImageExampleIcon />
                  </button>
                </div>
                <Switch.Root
                  className={CONFIG_SWITCH_CLASS}
                  checked={draftGenerationOptions.useMermaidImages}
                  disabled={generationStrategyLocked}
                  onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, useMermaidImages: checked }))}
                  aria-label="是否开启自动配图"
                >
                  <Switch.Thumb className={CONFIG_SWITCH_THUMB_CLASS} />
                </Switch.Root>
              </div>
              {draftGenerationOptions.useMermaidImages && (
                <label className={CONFIG_ROW_CLASS}>
                  <span><strong>配图数量上限</strong></span>
                  <input
                    type="number"
                    className={CONFIG_CONTROL_CLASS}
                    min="0"
                    max={Math.max(1, leaves.length)}
                    value={draftGenerationOptions.maxMermaidImages}
                    disabled={generationStrategyLocked}
                    onChange={(event) => setDraftGenerationOptions((prev) => ({
                      ...prev,
                      maxMermaidImages: Math.max(0, Math.min(Number(event.target.value) || 0, Math.max(1, leaves.length))),
                    }))}
                  />
                </label>
              )}
              <div className={CONFIG_ROW_CLASS}>
                <div className={CONFIG_IMAGE_TITLE_CLASS}>
                  <strong>生成 HTML 图片</strong>
                  <button
                    type="button"
                    className={CONFIG_EXAMPLE_BUTTON_CLASS}
                    onClick={() => setPreviewImage(imageGenerationExamples.html)}
                    aria-label="查看 HTML 生图示例"
                    title="查看 HTML 生图示例"
                  >
                    <ImageExampleIcon />
                  </button>
                </div>
                <Switch.Root
                  className={CONFIG_SWITCH_CLASS}
                  checked={draftGenerationOptions.useHtmlImages}
                  disabled={generationStrategyLocked}
                  onCheckedChange={(checked) => setDraftGenerationOptions((prev) => ({ ...prev, useHtmlImages: checked }))}
                  aria-label="是否生成 HTML 图片"
                >
                  <Switch.Thumb className={CONFIG_SWITCH_THUMB_CLASS} />
                </Switch.Root>
              </div>
              {draftGenerationOptions.useHtmlImages && (
                <>
                  <label className={CONFIG_ROW_CLASS}>
                    <span><strong>HTML 生图上限</strong></span>
                    <input
                      type="number"
                      className={CONFIG_CONTROL_CLASS}
                      min="0"
                      max={Math.max(1, leaves.length)}
                      value={draftGenerationOptions.maxHtmlImages}
                      disabled={generationStrategyLocked}
                      onChange={(event) => setDraftGenerationOptions((prev) => ({
                        ...prev,
                        maxHtmlImages: Math.max(0, Math.min(Number(event.target.value) || 0, Math.max(1, leaves.length))),
                      }))}
                    />
                  </label>
                  <div className={CONFIG_ROW_CLASS}>
                    <span><strong>高级设置</strong></span>
                    <Button variant="secondary" size="lg" onClick={openHtmlImageTypesDialog} disabled={generationStrategyLocked}>打开</Button>
                  </div>
                </>
              )}
              <label className={CONFIG_ROW_CLASS}>
                <span><strong>配图比例</strong></span>
                <Select
                  className={CONFIG_CONTROL_CLASS}
                  value={draftGenerationOptions.imageQuantity}
                  disabled={generationStrategyLocked}
                  onChange={(event) => changeImageQuantity(event.target.value)}
                >
                  {IMAGE_QUANTITY_OPTIONS.map((quantity) => (
                    <option value={quantity} key={quantity}>{quantity}%</option>
                  ))}
                </Select>
              </label>
              {draftGenerationOptions.imageQuantity > 0 && (
                <>
                  <div className={CONFIG_NOTE_CLASS}>
                    配图布局按比例档位分配份额；关闭某个布局后，其份额会按整数余数均分给仍开启的布局。至少保留一种可用布局。
                  </div>
                  {IMAGE_LAYOUT_OPTIONS.map(({ key, optionKey, label }) => {
                    const shares = draftImageLayoutShares[key];
                    const available = draftDefaultImageLayoutShares[key] > 0;
                    const checked = shares > 0;
                    const enabledCount = IMAGE_LAYOUT_OPTIONS.filter((option) => draftImageLayoutShares[option.key] > 0).length;
                    const isLastEnabled = checked && enabledCount === 1;
                    return (
                      <label className={CONFIG_ROW_CLASS} key={key}>
                        <span>
                          <strong>{label}</strong>
                          {!available && <small className="ml-2 text-xs text-ink-muted">当前比例不可用</small>}
                          {isLastEnabled && <small className="ml-2 text-xs text-ink-muted">至少保留一种布局</small>}
                        </span>
                        <div className="flex items-center gap-3">
                          <em className="not-italic tabular-nums text-ink-secondary">{shares}%</em>
                          <Switch.Root
                            className={CONFIG_SWITCH_CLASS}
                            checked={checked}
                            disabled={generationStrategyLocked || !available || isLastEnabled}
                            onCheckedChange={(nextChecked) => toggleImageLayout(optionKey, nextChecked)}
                            aria-label={`是否使用${label}布局`}
                          >
                            <Switch.Thumb className={CONFIG_SWITCH_THUMB_CLASS} />
                          </Switch.Root>
                        </div>
                      </label>
                    );
                  })}
                </>
              )}
            </div>
            <ImageAttachmentPicker
              drafts={generationAttachments}
              onChange={setGenerationAttachments}
              disabled={!multimodalEnabled || generationStrategyLocked}
            />
            <div className={REGENERATE_ACTIONS_CLASS}>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg">取消</Button>
              </Dialog.Close>
              <Button variant="secondary" size="lg" onClick={saveGenerationOptions} disabled={taskInFlight || paused}>
                保存配置
              </Button>
              {!paused && <Button size="lg" onClick={startGeneration} disabled={taskBlocksGeneration}>{canRetryMinimumWords ? '继续补足字数' : '开始生成'}</Button>}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={htmlImageTypesDialogOpen} onOpenChange={setHtmlImageTypesDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[120] bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={cn(REGENERATE_CARD_CLASS, 'z-[121] w-[min(640px,calc(100vw-40px))]')} aria-describedby={undefined}>
            <div className={REGENERATE_HEAD_CLASS}>
              <Dialog.Title>HTML 可生成的图片类型</Dialog.Title>
            </div>
            <textarea
              className={cn(REGENERATE_TEXTAREA_CLASS, 'min-h-[260px] flex-auto overflow-auto')}
              value={htmlImageTypesDraft}
              onChange={(event) => setHtmlImageTypesDraft(event.target.value)}
              aria-label="HTML 可生成的图片类型"
            />
            <div className={REGENERATE_ACTIONS_CLASS}>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg">取消</Button>
              </Dialog.Close>
              <Button size="lg" onClick={confirmHtmlImageTypes}>确认</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={Boolean(pendingMinimumWordsChoice)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingMinimumWordsChoice(null);
            setGenerationAttachments([]);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={CONFIG_CARD_CLASS}>
            <div className={REGENERATE_HEAD_CLASS}>
              <span className={SECTION_KICKER_CLASS}>补齐字数</span>
              <Dialog.Title>正文已生成，是否继续补齐字数？</Dialog.Title>
              <Dialog.Description>
                当前约 {pendingMinimumWordsChoice?.currentWords ?? totalWords} 字，STEP 03 设置的最低字数为 {pendingMinimumWordsChoice?.minimumWords ?? 0} 字。可以保留现有正文继续补齐，也可以清空后重新生成。
              </Dialog.Description>
            </div>
            <div className={CONFIG_NOTE_CLASS}>
              选择“继续补齐字数”会保留已生成正文，仅执行补目录和正文扩写；选择“清空重新生成”会覆盖当前全部正文。
            </div>
            <ImageAttachmentPicker
              drafts={generationAttachments}
              onChange={setGenerationAttachments}
              disabled={!multimodalEnabled}
            />
            <div className={REGENERATE_ACTIONS_CLASS}>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg">取消</Button>
              </Dialog.Close>
              <Button variant="secondary" size="lg" onClick={regenerateAfterMinimumWordsChoice} disabled={taskBlocksGeneration}>清空重新生成</Button>
              <Button size="lg" onClick={continueMinimumWordsExpansion} disabled={taskBlocksGeneration}>继续补齐字数</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={enableAdjustmentDialogOpen}
        onOpenChange={(open) => { if (!enableAdjustmentSubmitting) setEnableAdjustmentDialogOpen(open); }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={REGENERATE_CARD_CLASS}>
            <div className={REGENERATE_HEAD_CLASS}>
              <span className={SECTION_KICKER_CLASS}>AI 调整</span>
              <Dialog.Title>启用正文 AI 调整？</Dialog.Title>
              <Dialog.Description>
                启用后，目录与正文的修改由 AI 调整任务承担：可输入调整要求让 Agent 修改并同步目录/正文，也可在导出失败后一键修复。启用状态会持久化；手动编辑将关闭，需要手动修改时请重置正文阶段（会清空已生成正文，目录与全局事实保留）。项目权限隔离保持不变。
              </Dialog.Description>
            </div>
            <div className={REGENERATE_ACTIONS_CLASS}>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg" disabled={enableAdjustmentSubmitting}>取消</Button>
              </Dialog.Close>
              <Button size="lg" onClick={() => void enableDocumentAdjustment()} disabled={enableAdjustmentSubmitting}>
                {enableAdjustmentSubmitting ? '正在启用...' : '确认启用'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={resetDialogOpen}
        onOpenChange={(open) => { if (!resetSubmitting) setResetDialogOpen(open); }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={REGENERATE_CARD_CLASS}>
            <div className={REGENERATE_HEAD_CLASS}>
              <span className={SECTION_KICKER_CLASS}>重置正文</span>
              <Dialog.Title>重置正文阶段？</Dialog.Title>
              <Dialog.Description>
                将清空已生成正文、正文编排缓存与正文/调整任务，并退出 AI 调整恢复手动修改模式。目录、全局事实与生成配置会保留。此操作不可撤销。
              </Dialog.Description>
            </div>
            <div className={REGENERATE_ACTIONS_CLASS}>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg" disabled={resetSubmitting}>取消</Button>
              </Dialog.Close>
              <Button variant="danger" size="lg" onClick={() => void resetContentStage()} disabled={resetSubmitting || !onContentGenerationReset}>
                {resetSubmitting ? '正在重置...' : '确认重置'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={Boolean(requirementItem)}
        onOpenChange={(open) => {
          if (!open) {
            setRequirementItem(null);
            setRegenerateRequirement('');
            setRegenerateAttachments([]);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          <Dialog.Content className={REGENERATE_CARD_CLASS}>
            <div className={REGENERATE_HEAD_CLASS}>
              <span className={SECTION_KICKER_CLASS}>{documentAdjustmentEnabled ? 'AI 调整' : '重新生成'}</span>
              <Dialog.Title>{requirementItem?.id} {requirementItem?.title}</Dialog.Title>
              <Dialog.Description>{documentAdjustmentEnabled ? '输入本次小节修改要求，AI 调整会同步修改当前小节正文与目录（如标题/描述），未要求的内容保持不变。' : '输入本次重新生成的具体要求，AI 会只覆盖当前小节正文。'}</Dialog.Description>
            </div>
            <textarea
              className={cn(REGENERATE_TEXTAREA_CLASS, 'min-h-0 flex-auto overflow-auto')}
              value={regenerateRequirement}
              onChange={(event) => setRegenerateRequirement(event.target.value)}
              placeholder="例如：强化实施步骤，减少背景描述，突出设备配置与运维响应。"
            />
            <ImageAttachmentPicker
              drafts={regenerateAttachments}
              onChange={setRegenerateAttachments}
              disabled={!multimodalEnabled || taskBlocksGeneration}
            />
            <div className={REGENERATE_ACTIONS_CLASS}>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg">取消</Button>
              </Dialog.Close>
              <Button size="lg" onClick={startSectionRegeneration} disabled={taskBlocksGeneration}>{documentAdjustmentEnabled ? '交给 AI 调整' : '开始重新生成'}</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={Boolean(previewImage)} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="image-preview-modal" />
          <Dialog.Content className="image-preview-card">
            <Dialog.Close className="image-preview-close" type="button" aria-label="关闭图片预览">×</Dialog.Close>
            <Dialog.Title>{previewImage?.alt || '图片预览'}</Dialog.Title>
            {previewImage && <img src={previewImage.src} alt={previewImage.alt} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <WordPreviewDialog
        open={wordPreviewOpen}
        onOpenChange={setWordPreviewOpen}
        title={selectedItem ? `${selectedItem.id} ${selectedItem.title}` : 'Word 预览'}
        outline={previewOutline}
        exportFormat={exportFormat}
        projectName={outlineData?.project_name}
      />
      <BusinessChapterPreviewDialog
        open={businessPreviewOpen}
        onOpenChange={setBusinessPreviewOpen}
        nodeId={selectedItem?.id || ''}
        title={selectedItem ? `${selectedItem.id} ${selectedItem.title}` : '商务章节 Word 预览'}
      />
    </div>
  );
}

export default ContentEditPage;
