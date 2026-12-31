import * as Dialog from '@radix-ui/react-dialog';
import { Settings as SettingsIcon } from 'lucide-react';
import * as Switch from '@radix-ui/react-switch';
import { useEffect, useMemo, useRef, useState } from 'react';
import { isLibreOfficeRequiredMessage, MarkdownEditor, MarkdownFullscreenViewer, MarkdownRenderer, ToolbarArrowLeftIcon, ToolbarArrowRightIcon, ToolbarDocumentIcon, useDocumentParseNotice, useToast } from '../../../shared/ui';
import type { WorkflowActionGroup } from '../../../shared/ui/primitives';
import { hasExportableRejectionResults } from '../exportState';
import { Badge, Button, Card, PageHeader, WorkflowActionBar } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';
import type {
  LogicCheckFinding,
  LogicCheckResultState,
  RejectionBackgroundTaskState,
  RejectionCheckFinding,
  RejectionCheckStep,
  RejectionCheckOptions,
  RejectionCheckResultState,
  RejectionCheckResultTab,
  RejectionCheckRunStatus,
  RejectionCheckWorkspaceState,
  RejectionDocumentContent,
  RejectionDocumentRole,
  RejectionDocumentSource,
  RejectionDocumentTabId,
  RejectionExtractionState,
  RejectionResultTab,
  TypoCheckFinding,
  TypoCheckResultState,
} from '../types';

const steps: RejectionCheckStep[] = ['documents', 'items', 'results'];

const stepLabels: Record<RejectionCheckStep, string> = {
  documents: '选择标书',
  items: '无效与废标项',
  results: '检查结果',
};

const resultTabs: Array<{ id: RejectionResultTab; label: string }> = [
  { id: 'analysis', label: '解析结果' },
  { id: 'custom', label: '自定义检查项' },
];

const checkResultTabs: Array<{ id: RejectionCheckResultTab; label: string; description: string }> = [
  { id: 'rejection', label: '废标项检查', description: '根据无效与废标项检查投标文件响应风险' },
  { id: 'typo', label: '错别字检查', description: '检查投标文件中的错别字和明显文字错误' },
  { id: 'logic', label: '逻辑谬误检查', description: '检查前后矛盾、逻辑不一致和表达漏洞' },
];

const defaultCheckOptions: RejectionCheckOptions = {
  rejectionCheck: true,
  typoCheck: true,
  logicCheck: true,
};

const documentLabels: Record<RejectionDocumentRole, string> = {
  tender: '招标文件',
  bid: '投标文件',
};

const sourceLabels: Record<RejectionDocumentSource, string> = {
  upload: '上传解析',
  'technical-plan': '技术方案',
};

const extractionStatusLabels: Record<RejectionExtractionState['status'], string> = {
  idle: '待解析',
  running: '解析中',
  success: '已完成',
  error: '解析失败',
};

const checkRunStatusLabels: Record<RejectionCheckRunStatus, string> = {
  idle: '待检查',
  running: '检查中',
  success: '已完成',
  error: '检查失败',
};

type RejectionCheckTabStatus = RejectionCheckRunStatus | 'disabled';

const checkTabStatusLabels: Record<RejectionCheckTabStatus, string> = {
  ...checkRunStatusLabels,
  disabled: '未启用',
};

const findingTypeLabels: Record<RejectionCheckFinding['type'], string> = {
  invalidBid: '无效标',
  rejectionItem: '废标项',
};

const findingSeverityLabels: Record<RejectionCheckFinding['severity'], string> = {
  high: '高风险',
  medium: '中风险',
  low: '低风险',
};

const SECTION_KICKER_CLASS = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';

const RESULT_STATUS_CLASS = 'grid min-w-[180px] gap-1 rounded-lg border px-3.5 py-2.5 transition-[background,border-color,box-shadow,color,transform] duration-150';
const RESULT_STATUS_TONE_CLASS: Record<'idle' | 'running' | 'success' | 'error', string> = {
  idle: 'border-line bg-surface-subtle',
  running: 'border-brand-subtle bg-brand-subtle',
  success: 'border-[var(--status-success)]/20 bg-[var(--status-success-bg)]',
  error: 'border-[var(--status-danger)]/20 bg-[var(--status-danger-bg)]',
};

const DOCUMENT_TABS_CLASS = 'inline-flex w-max max-w-full items-center gap-1 rounded-full border border-line bg-surface-subtle p-1 shadow-sm max-[860px]:w-full max-[860px]:overflow-x-auto';
const DOCUMENT_TAB_BASE_CLASS = 'inline-flex min-h-[38px] min-w-[116px] items-center justify-center rounded-full border-0 px-[18px] py-[9px] text-center text-ink-secondary transition-colors max-[860px]:flex-[1_0_auto]';
const DOCUMENT_TAB_ACTIVE_CLASS = 'bg-surface text-ink shadow-sm';
const DOCUMENT_TAB_LABEL_CLASS = 'text-[15px] text-inherit';

const CHECK_TAB_BASE_CLASS = 'grid min-h-[86px] gap-2.5 border-0 border-r border-line px-5 py-4 text-left transition-colors last:border-r-0 max-[860px]:border-r-0';
const CHECK_TAB_TONE_CLASS: Record<RejectionCheckTabStatus, string> = {
  idle: 'bg-surface-subtle text-ink-muted',
  disabled: 'bg-surface-subtle text-ink-muted',
  running: 'bg-brand-subtle text-brand',
  success: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  error: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
};

const FINDING_TAG_BASE_CLASS = 'flex-none rounded-full px-2 py-1 text-xs font-black not-italic';
const FINDING_TAG_TONE_CLASS: Record<'invalidBid' | 'rejectionItem' | 'typo' | 'logic', string> = {
  invalidBid: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  rejectionItem: 'bg-brand-subtle text-brand',
  typo: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  logic: 'bg-[var(--status-info-bg)] text-[var(--status-info)]',
};
const FINDING_FILE_TAG_CLASS = 'flex-none rounded-full bg-brand-subtle px-2 py-1 text-xs font-black not-italic text-brand';
const FINDING_SEVERITY_CLASS = 'flex-none rounded-full px-2 py-1 text-xs font-black not-italic';
const FINDING_SEVERITY_TONE_CLASS: Record<RejectionCheckFinding['severity'], string> = {
  high: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  medium: 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  low: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
};

const FINDING_ITEM_CLASS = 'overflow-hidden rounded-lg border bg-surface';
const FINDING_ROW_CLASS = 'grid grid-cols-[minmax(0,1fr)_auto] items-stretch gap-2.5 p-3 max-[860px]:grid-cols-1';
const FINDING_TOGGLE_CLASS = 'flex min-w-0 items-center gap-3 rounded-lg border-0 bg-transparent px-3 py-2.5 text-left text-inherit transition-colors hover:bg-brand-subtle';
const FINDING_CHEVRON_CLASS = 'grid h-7 w-7 flex-none place-items-center rounded-full bg-brand-subtle text-[18px] font-black text-brand';
const FINDING_TITLE_WRAP_CLASS = 'grid min-w-0 gap-1.5';
const FINDING_TITLE_LINE_CLASS = 'flex min-w-0 items-center gap-2 max-[860px]:flex-wrap';
const FINDING_TITLE_CLASS = 'overflow-hidden text-ellipsis whitespace-nowrap text-base text-ink max-[860px]:whitespace-normal';
const FINDING_SUMMARY_CLASS = 'overflow-hidden text-ellipsis whitespace-nowrap text-[13px] leading-[1.55] text-ink-secondary max-[860px]:whitespace-normal';
const FINDING_ACTIONS_CLASS = 'flex items-center gap-2 max-[860px]:flex-wrap max-[860px]:justify-self-end';
const FINDING_DELETE_CLASS = 'self-center justify-self-end rounded-full border-0 bg-[var(--status-danger-bg)] px-3 py-2 font-extrabold text-[var(--status-danger)] transition-colors hover:bg-[var(--status-danger)]/15';
const FINDING_COPY_CLASS = 'self-center rounded-full border-0 bg-brand-subtle px-3 py-2 font-extrabold text-brand transition-colors hover:bg-brand-subtle';
const FINDING_DETAIL_CLASS = 'grid grid-cols-2 gap-3 px-4 pb-4 max-[860px]:grid-cols-1';

const EMPTY_STATE_CLASS = 'grid content-center justify-items-center bg-surface p-12 text-center';
const FINDING_EMPTY_CLASS = `${EMPTY_STATE_CLASS} min-h-[220px] flex-1`;
const READER_EMPTY_CLASS = `${EMPTY_STATE_CLASS} min-h-0`;
const EMPTY_STATE_TITLE_CLASS = 'text-xl text-ink';
const EMPTY_STATE_TEXT_CLASS = 'm-0 mt-3 max-w-[520px] leading-[1.8] text-ink-secondary';

const READER_CARD_CLASS = 'grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden';
const READER_HEAD_CLASS = 'flex min-w-0 items-center justify-between gap-3 border-b border-line px-5 py-[18px] max-[860px]:flex-col max-[860px]:items-stretch';
const READER_HEAD_TITLE_CLASS = 'text-[18px] text-ink';
const READER_HEAD_META_CLASS = 'min-w-0 truncate text-[13px] text-ink-muted';

const FINDING_LIST_CLASS = 'grid gap-3';
const FINDING_GROUP_CLASS = 'grid gap-2.5';
const FINDING_GROUP_HEAD_CLASS = 'flex items-center justify-between gap-3 rounded-lg border border-brand-subtle bg-surface px-3 py-2.5 text-ink-secondary max-[860px]:flex-col max-[860px]:items-stretch';

const CHECK_SUMMARY_CLASS = 'flex items-center justify-between gap-[18px] max-[860px]:flex-col max-[860px]:items-stretch';
const CHECK_SUMMARY_TITLE_CLASS = 'my-2 text-[26px] tracking-[-0.025em] text-ink';
const CHECK_SUMMARY_TEXT_CLASS = 'm-0 leading-[1.8] text-ink-secondary';
const RESULT_STATUS_TITLE_CLASS = 'text-sm font-extrabold text-ink';
const RESULT_STATUS_DESC_CLASS = 'truncate text-xs text-ink-muted';

const BID_FILTER_CLASS = 'flex flex-wrap gap-2 pb-0.5 pt-1 max-[860px]:flex-nowrap max-[860px]:overflow-x-auto max-[860px]:pb-1.5';
const BID_FILTER_BUTTON_BASE_CLASS = 'inline-flex items-center gap-1.5 rounded-full border px-[11px] py-[7px] font-extrabold max-[860px]:flex-none';
const BID_FILTER_BUTTON_ACTIVE_CLASS = 'border-brand-subtle bg-brand-subtle text-brand';
const BID_FILTER_BUTTON_CLASS = 'border-line bg-surface text-ink-secondary';
const BID_FILTER_COUNT_CLASS = 'min-w-[18px] rounded-full bg-line px-1.5 py-0.5 text-xs';

const FINDING_DETAIL_BLOCK_CLASS = 'grid content-start gap-2 rounded-lg border border-line bg-surface p-3.5';
const FINDING_MARKDOWN_CLASS = 'min-h-0 border-0 bg-transparent p-0 text-[13px] leading-[1.7] text-ink-secondary [&_p]:m-0 [&_ul]:m-0 [&_ol]:m-0';
const TYPO_EXCERPT_CLASS = 'm-0 whitespace-pre-wrap text-[13px] leading-[1.7] text-ink-secondary [&_mark]:rounded-md [&_mark]:bg-[var(--status-warning-bg)] [&_mark]:px-1 [&_mark]:py-px [&_mark]:font-black [&_mark]:text-[var(--status-warning)]';

const CHECK_CONFIG_CARD_CLASS = 'fixed left-1/2 top-1/2 z-[101] grid max-h-[min(760px,calc(100vh_-_40px))] w-[min(560px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_minmax(0,1fr)_auto] gap-[18px] overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg';
const CHECK_CONFIG_LIST_CLASS = 'grid min-h-0 grid-cols-2 gap-3 overflow-auto pr-1 [scrollbar-gutter:stable] max-[860px]:grid-cols-1';
const CHECK_CONFIG_ROW_CLASS = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-[18px] rounded-lg border border-line bg-surface-subtle p-4 [&>span]:grid [&>span]:gap-1.5 [&_strong]:text-[15px] [&_strong]:text-ink [&_small]:m-0 [&_small]:text-[13px] [&_small]:leading-[1.65] [&_small]:text-ink-secondary';
const CHECK_CONFIG_SWITCH_CLASS = 'relative h-7 w-12 rounded-full border border-line-strong bg-line p-0 shadow-xs transition-[background,border-color,opacity] duration-[160ms] data-[state=checked]:border-brand/30 data-[state=checked]:bg-surface data-[disabled]:cursor-not-allowed data-[disabled]:opacity-[0.48]';
const CHECK_CONFIG_SWITCH_THUMB_CLASS = 'block h-[22px] w-[22px] translate-x-[3px] rounded-full bg-surface shadow-xs transition-transform duration-[160ms] data-[state=checked]:translate-x-[21px]';
const CHECK_CONFIG_ACTIONS_CLASS = 'flex flex-none flex-wrap justify-end gap-2.5';

function createEmptyExtractionState(): RejectionExtractionState {
  return { status: 'idle', content: '' };
}

function createEmptyRejectionCheckResultState(): RejectionCheckResultState {
  return { status: 'idle', findings: [] };
}

function createEmptyTypoCheckResultState(): TypoCheckResultState {
  return { status: 'idle', findings: [] };
}

function createEmptyLogicCheckResultState(): LogicCheckResultState {
  return { status: 'idle', findings: [] };
}

function normalizeBackgroundTaskState(state?: Partial<RejectionBackgroundTaskState> | null): RejectionBackgroundTaskState | undefined {
  if (!state || typeof state !== 'object') return undefined;
  const type = state.type === 'rejection-items-extraction' || state.type === 'rejection-check-run' ? state.type : undefined;
  const status = state.status === 'running' || state.status === 'success' || state.status === 'error' ? state.status : undefined;
  if (!type || !status || typeof state.task_id !== 'string') return undefined;

  return {
    task_id: state.task_id,
    type,
    status,
    progress: Number.isFinite(Number(state.progress)) ? Number(state.progress) : 0,
    logs: Array.isArray(state.logs) ? state.logs.map((item) => String(item)) : [],
    started_at: typeof state.started_at === 'string' ? state.started_at : new Date().toISOString(),
    updated_at: typeof state.updated_at === 'string' ? state.updated_at : new Date().toISOString(),
    error: typeof state.error === 'string' ? state.error : undefined,
  };
}

function normalizeCheckOptions(options?: Partial<RejectionCheckOptions> | null): RejectionCheckOptions {
  return {
    rejectionCheck: true,
    typoCheck: options?.typoCheck !== false,
    logicCheck: options?.logicCheck !== false,
  };
}

function isCheckResultTabEnabled(tabId: RejectionCheckResultTab, options: RejectionCheckOptions) {
  if (tabId === 'rejection') return options.rejectionCheck;
  if (tabId === 'typo') return options.typoCheck;
  return options.logicCheck;
}

function getCheckResultTabProgress(status: RejectionCheckTabStatus, progressMessage?: string) {
  if (status === 'success' || status === 'error') return 100;
  if (status !== 'running') return 0;
  if (progressMessage?.includes('第三轮')) return 85;
  if (progressMessage?.includes('校验')) return 78;
  if (progressMessage?.includes('第二轮')) return 60;
  if (progressMessage?.includes('识别') || progressMessage?.includes('逻辑')) return 55;
  return 30;
}

function normalizeExtractionState(state?: Partial<RejectionExtractionState> | null): RejectionExtractionState {
  if (!state) {
    return createEmptyExtractionState();
  }

  const content = typeof state.content === 'string' ? stripTripleQuoteWrapper(state.content) : '';
  const status = ['idle', 'running', 'success', 'error'].includes(state.status || '') ? state.status : 'idle';
  return {
    ...state,
    status: status as RejectionExtractionState['status'],
    content,
    error: state.error,
  };
}

function normalizeFindingState(item: Partial<RejectionCheckFinding> | null | undefined, index: number): RejectionCheckFinding | null {
  if (!item) return null;
  const type = item.type === 'invalidBid' || item.type === 'rejectionItem' ? item.type : 'rejectionItem';
  const severity = item.severity === 'high' || item.severity === 'medium' || item.severity === 'low' ? item.severity : 'medium';
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  const bidEvidence = typeof item.bidEvidence === 'string' ? item.bidEvidence.trim() : '';
  const riskReason = typeof item.riskReason === 'string' ? item.riskReason.trim() : '';
  if (!title || !bidEvidence || !riskReason) return null;

  return {
    id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `rejection-finding-${index + 1}`,
    bidDocumentId: typeof item.bidDocumentId === 'string' && item.bidDocumentId.trim() ? item.bidDocumentId.trim() : '',
    type,
    severity,
    title,
    summary: typeof item.summary === 'string' && item.summary.trim() ? item.summary.trim() : title,
    requirement: typeof item.requirement === 'string' && item.requirement.trim() ? item.requirement.trim() : '未明确引用具体检查依据，请人工复核。',
    bidEvidence,
    riskReason,
    suggestion: typeof item.suggestion === 'string' && item.suggestion.trim() ? item.suggestion.trim() : '请结合招标文件要求和投标文件原文人工复核后处理。',
  };
}

function normalizeRejectionCheckResultState(state?: Partial<RejectionCheckResultState> | null): RejectionCheckResultState {
  if (!state) {
    return createEmptyRejectionCheckResultState();
  }

  const findings = Array.isArray(state.findings)
    ? state.findings.map((item, index) => normalizeFindingState(item, index)).filter((item): item is RejectionCheckFinding => Boolean(item))
    : [];
  const status = ['idle', 'running', 'success', 'error'].includes(state.status || '') ? state.status : 'idle';
  const activeFindingId = findings.some((item) => item.id === state.activeFindingId) ? state.activeFindingId : undefined;

  return {
    ...state,
    status: status as RejectionCheckRunStatus,
    findings,
    activeFindingId,
  };
}

function normalizeTypoFindingState(item: Partial<TypoCheckFinding> | null | undefined, index: number): TypoCheckFinding | null {
  if (!item) return null;
  const wrongText = typeof item.wrongText === 'string' ? item.wrongText.trim() : '';
  const correctText = typeof item.correctText === 'string' ? item.correctText.trim() : '';
  const originalExcerpt = typeof item.originalExcerpt === 'string' ? item.originalExcerpt.trim() : '';
  if (!wrongText || !correctText || !originalExcerpt || wrongText === correctText) return null;

  return {
    id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `typo-finding-${index + 1}`,
    bidDocumentId: typeof item.bidDocumentId === 'string' && item.bidDocumentId.trim() ? item.bidDocumentId.trim() : '',
    wrongText,
    correctText,
    originalExcerpt,
    reason: typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim() : '疑似错别字，请结合原文复核。',
    locationHint: typeof item.locationHint === 'string' && item.locationHint.trim() ? item.locationHint.trim() : undefined,
  };
}

function normalizeTypoCheckResultState(state?: Partial<TypoCheckResultState> | null): TypoCheckResultState {
  if (!state) {
    return createEmptyTypoCheckResultState();
  }

  const findings = Array.isArray(state.findings)
    ? state.findings.map((item, index) => normalizeTypoFindingState(item, index)).filter((item): item is TypoCheckFinding => Boolean(item))
    : [];
  const status = ['idle', 'running', 'success', 'error'].includes(state.status || '') ? state.status : 'idle';
  const activeFindingId = findings.some((item) => item.id === state.activeFindingId) ? state.activeFindingId : undefined;

  return {
    ...state,
    status: status as RejectionCheckRunStatus,
    findings,
    activeFindingId,
  };
}

function normalizeLogicFindingState(item: Partial<LogicCheckFinding> | null | undefined, index: number): LogicCheckFinding | null {
  if (!item) return null;
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  const fallacyReason = typeof item.fallacyReason === 'string' ? item.fallacyReason.trim() : '';
  if (!title || !fallacyReason) return null;

  return {
    id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `logic-finding-${index + 1}`,
    bidDocumentId: typeof item.bidDocumentId === 'string' && item.bidDocumentId.trim() ? item.bidDocumentId.trim() : '',
    title,
    originalText: typeof item.originalText === 'string' && item.originalText.trim() ? item.originalText.trim() : '未提供明确原文摘录，请结合位置线索复核。',
    locationHint: typeof item.locationHint === 'string' && item.locationHint.trim() ? item.locationHint.trim() : '未明确具体位置，请结合原文摘录复核。',
    fallacyReason,
    suggestion: typeof item.suggestion === 'string' && item.suggestion.trim() ? item.suggestion.trim() : '请结合投标文件上下文人工复核后修改。',
  };
}

function normalizeLogicCheckResultState(state?: Partial<LogicCheckResultState> | null): LogicCheckResultState {
  if (!state) {
    return createEmptyLogicCheckResultState();
  }

  const findings = Array.isArray(state.findings)
    ? state.findings.map((item, index) => normalizeLogicFindingState(item, index)).filter((item): item is LogicCheckFinding => Boolean(item))
    : [];
  const status = ['idle', 'running', 'success', 'error'].includes(state.status || '') ? state.status : 'idle';
  const activeFindingId = findings.some((item) => item.id === state.activeFindingId) ? state.activeFindingId : undefined;

  return {
    ...state,
    status: status as RejectionCheckRunStatus,
    findings,
    activeFindingId,
  };
}

function formatCharacterCount(length: number) {
  if (length >= 10000) return `${(length / 10000).toFixed(1)} 万字`;
  return `${length} 字`;
}

function formatContentLength(content: string) {
  return formatCharacterCount(content.trim().length);
}

function formatImportedAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('zh-CN', { hour12: false });
}

function getFileBadge(document: RejectionDocumentContent) {
  if (document.source === 'technical-plan') return '方案';
  const extension = document.fileName.split('.').pop()?.trim();
  return extension ? extension.slice(0, 4).toUpperCase() : 'DOC';
}

function createDocumentSignature(document: RejectionDocumentContent | null) {
  if (!document) {
    return '';
  }

  const content = document.content.trim();
  const signatureId = document.role === 'bid' && document.id === 'bid-1' ? 'bid' : document.id || document.role;
  return [
    signatureId,
    document.source,
    document.fileName,
    content.length,
    content.slice(0, 800),
    content.slice(-800),
  ].join('\n---yibiao-rejection-signature---\n');
}

function createRejectionCheckInputSignature(
  bidDocuments: RejectionDocumentContent[],
  invalidBidAndRejectionItems: string,
  customCheckItems: string,
) {
  const bidSignature = bidDocuments.map(createDocumentSignature).filter(Boolean).join('\n---yibiao-rejection-bid-document---\n');
  const analysis = invalidBidAndRejectionItems.trim();
  if (!bidSignature || !analysis) {
    return '';
  }

  const custom = customCheckItems.trim();
  return [
    bidSignature,
    analysis.length,
    analysis.slice(0, 800),
    analysis.slice(-800),
    custom.length,
    custom.slice(0, 800),
    custom.slice(-800),
  ].join('\n---yibiao-rejection-check-input---\n');
}

function getBidDocumentLabel(bidDocuments: RejectionDocumentContent[], documentId: string) {
  const index = bidDocuments.findIndex((document) => document.id === documentId);
  return index >= 0 ? `投标文件${index + 1}` : '投标文件';
}

function getTenderDocumentLabel(tenderDocuments: RejectionDocumentContent[], documentId: string) {
  const index = tenderDocuments.findIndex((document) => document.id === documentId);
  return index >= 0 ? `招标文件${index + 1}` : '招标文件';
}

function createBidDocumentsSignature(bidDocuments: RejectionDocumentContent[]) {
  return bidDocuments.map(createDocumentSignature).filter(Boolean).join('\n---yibiao-rejection-bid-signature---\n');
}

function stripTripleQuoteWrapper(content: string) {
  const trimmed = content.trim();
  if (trimmed.startsWith("'''") && trimmed.endsWith("'''")) {
    return trimmed.slice(3, -3).trim();
  }
  return content;
}

function DocumentFilePill({ document, onRemove }: { document: RejectionDocumentContent; onRemove?: () => void }) {
  return (
    <article className="flex min-w-0 items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
      <div className="grid h-[46px] w-[46px] flex-none place-items-center rounded-lg bg-brand text-xs font-black text-brand-fg">{getFileBadge(document)}</div>
      <div className="grid min-w-0 flex-1 gap-1">
        <strong className="overflow-hidden text-ellipsis whitespace-nowrap text-ink" title={document.fileName}>{document.fileName}</strong>
        <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-ink-secondary">{sourceLabels[document.source]} · {formatContentLength(document.content)} · {formatImportedAt(document.importedAt)}</span>
      </div>
      {onRemove && (
        <button type="button" className="shrink-0 rounded-full border-0 bg-[var(--status-danger-bg)] px-2.5 py-[7px] font-bold text-[var(--status-danger)]" onClick={onRemove} aria-label={`移除${documentLabels[document.role]}`}>
          移除
        </button>
      )}
    </article>
  );
}

function FindingDetailBlock({ label, content, allowRawHtml = false }: { label: string; content: string; allowRawHtml?: boolean }) {
  return (
    <div className={FINDING_DETAIL_BLOCK_CLASS}>
      <strong className="text-sm text-ink">{label}</strong>
      <MarkdownFullscreenViewer className={cn('markdown-viewer', FINDING_MARKDOWN_CLASS)} showFullscreen={false}>
        <MarkdownRenderer allowRawHtml={allowRawHtml}>
          {content || '未提供'}
        </MarkdownRenderer>
      </MarkdownFullscreenViewer>
    </div>
  );
}

function escapeInlineHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function highlightMarkdownText(content: string, target: string) {
  if (!target) {
    return content;
  }

  const parts = content.split(target);
  if (parts.length <= 1) {
    return content;
  }

  return parts.map((part, index) => index < parts.length - 1
    ? `${part}<mark>${escapeInlineHtml(target)}</mark>`
    : part).join('');
}

function TypoOriginalBlock({ excerpt, wrongText }: { excerpt: string; wrongText: string }) {
  const highlightedContent = highlightMarkdownText(excerpt || '未提供', wrongText);

  return (
    <div className={FINDING_DETAIL_BLOCK_CLASS}>
      <strong className="text-sm text-ink">原文内容</strong>
      <MarkdownFullscreenViewer className={cn('markdown-viewer', FINDING_MARKDOWN_CLASS, TYPO_EXCERPT_CLASS)} showFullscreen={false}>
        <MarkdownRenderer allowRawHtml>
          {highlightedContent}
        </MarkdownRenderer>
      </MarkdownFullscreenViewer>
    </div>
  );
}

function RejectionFindingItem({ finding, bidLabel, expanded, onToggle, onDelete }: { finding: RejectionCheckFinding; bidLabel: string; expanded: boolean; onToggle: () => void; onDelete: () => void }) {
  return (
    <article className={cn(FINDING_ITEM_CLASS, expanded ? 'border-brand-subtle' : 'border-line')}>
      <div className={FINDING_ROW_CLASS}>
        <button
          type="button"
          className={FINDING_TOGGLE_CLASS}
          onClick={onToggle}
          aria-expanded={expanded}
        >
          <span className={FINDING_CHEVRON_CLASS} aria-hidden="true">{expanded ? '-' : '+'}</span>
          <span className={FINDING_TITLE_WRAP_CLASS}>
            <span className={FINDING_TITLE_LINE_CLASS}>
              <strong className={FINDING_TITLE_CLASS}>{finding.title}</strong>
              <em className={FINDING_FILE_TAG_CLASS}>{bidLabel}</em>
              <em className={cn(FINDING_TAG_BASE_CLASS, FINDING_TAG_TONE_CLASS[finding.type])}>{findingTypeLabels[finding.type]}</em>
              <em className={cn(FINDING_SEVERITY_CLASS, FINDING_SEVERITY_TONE_CLASS[finding.severity])}>{findingSeverityLabels[finding.severity]}</em>
            </span>
            <small className={FINDING_SUMMARY_CLASS}>{finding.summary}</small>
          </span>
        </button>
        <button type="button" className={FINDING_DELETE_CLASS} onClick={onDelete} aria-label={`删除${finding.title}`}>
          删除
        </button>
      </div>

      {expanded && (
        <div className={FINDING_DETAIL_CLASS}>
          <FindingDetailBlock label="检查依据" content={finding.requirement} allowRawHtml />
          <FindingDetailBlock label="投标文件证据" content={finding.bidEvidence} allowRawHtml />
          <FindingDetailBlock label="风险原因" content={finding.riskReason} />
          <FindingDetailBlock label="处理建议" content={finding.suggestion} />
        </div>
      )}
    </article>
  );
}

function TypoFindingItem({ finding, bidLabel, expanded, onToggle, onDelete, onCopyOriginal, onCopyWrong }: { finding: TypoCheckFinding; bidLabel: string; expanded: boolean; onToggle: () => void; onDelete: () => void; onCopyOriginal: () => void; onCopyWrong: () => void }) {
  return (
    <article className={cn(FINDING_ITEM_CLASS, expanded ? 'border-brand-subtle' : 'border-line')}>
      <div className={FINDING_ROW_CLASS}>
        <button
          type="button"
          className={FINDING_TOGGLE_CLASS}
          onClick={onToggle}
          aria-expanded={expanded}
        >
          <span className={FINDING_CHEVRON_CLASS} aria-hidden="true">{expanded ? '-' : '+'}</span>
          <span className={FINDING_TITLE_WRAP_CLASS}>
            <span className={FINDING_TITLE_LINE_CLASS}>
              <strong className={cn('inline-flex min-w-0 items-center gap-1.5', FINDING_TITLE_CLASS)}>
                <span>{finding.wrongText}</span>
                <i className="not-italic text-ink-muted" aria-hidden="true">-&gt;</i>
                <span>{finding.correctText}</span>
              </strong>
              <em className={cn(FINDING_TAG_BASE_CLASS, FINDING_TAG_TONE_CLASS.typo)}>错别字</em>
              <em className={FINDING_FILE_TAG_CLASS}>{bidLabel}</em>
            </span>
            <small className={FINDING_SUMMARY_CLASS}>{finding.reason}</small>
          </span>
        </button>
        <div className={FINDING_ACTIONS_CLASS}>
          <button type="button" className={FINDING_COPY_CLASS} onClick={onCopyWrong} aria-label={`复制错字${finding.wrongText}`}>
            复制错字
          </button>
          <button type="button" className={FINDING_COPY_CLASS} onClick={onCopyOriginal} aria-label={`复制${finding.wrongText}所在原文`}>
            复制原文
          </button>
          <button type="button" className={FINDING_DELETE_CLASS} onClick={onDelete} aria-label={`删除${finding.wrongText}`}>
            删除
          </button>
        </div>
      </div>

      {expanded && (
        <div className={FINDING_DETAIL_CLASS}>
          <TypoOriginalBlock excerpt={finding.originalExcerpt} wrongText={finding.wrongText} />
          <FindingDetailBlock label="判断原因" content={finding.reason} />
        </div>
      )}
    </article>
  );
}

function LogicFindingItem({ finding, bidLabel, expanded, onToggle, onDelete }: { finding: LogicCheckFinding; bidLabel: string; expanded: boolean; onToggle: () => void; onDelete: () => void }) {
  return (
    <article className={cn(FINDING_ITEM_CLASS, expanded ? 'border-brand-subtle' : 'border-line')}>
      <div className={FINDING_ROW_CLASS}>
        <button
          type="button"
          className={FINDING_TOGGLE_CLASS}
          onClick={onToggle}
          aria-expanded={expanded}
        >
          <span className={FINDING_CHEVRON_CLASS} aria-hidden="true">{expanded ? '-' : '+'}</span>
          <span className={FINDING_TITLE_WRAP_CLASS}>
            <span className={FINDING_TITLE_LINE_CLASS}>
              <strong className={FINDING_TITLE_CLASS}>{finding.title}</strong>
              <em className={FINDING_FILE_TAG_CLASS}>{bidLabel}</em>
              <em className={cn(FINDING_TAG_BASE_CLASS, FINDING_TAG_TONE_CLASS.logic)}>逻辑谬误</em>
            </span>
            <small className={FINDING_SUMMARY_CLASS}>{finding.locationHint}</small>
          </span>
        </button>
        <button type="button" className={FINDING_DELETE_CLASS} onClick={onDelete} aria-label={`删除${finding.title}`}>
          删除
        </button>
      </div>

      {expanded && (
        <div className={FINDING_DETAIL_CLASS}>
          <FindingDetailBlock label="原文与位置" content={`${finding.locationHint}\n\n${finding.originalText}`} allowRawHtml />
          <FindingDetailBlock label="谬误原因" content={finding.fallacyReason} />
          <FindingDetailBlock label="修改建议" content={finding.suggestion} />
        </div>
      )}
    </article>
  );
}

function RejectionCheckPage() {
  const [step, setStep] = useState<RejectionCheckStep>('documents');
  const [tenderDocument, setTenderDocument] = useState<RejectionDocumentContent | null>(null);
  const [tenderDocuments, setTenderDocuments] = useState<RejectionDocumentContent[]>([]);
  const [bidDocuments, setBidDocuments] = useState<RejectionDocumentContent[]>([]);
  const [activeDocumentTab, setActiveDocumentTab] = useState<RejectionDocumentTabId>('tender');
  const [activeResultTab, setActiveResultTab] = useState<RejectionResultTab>('analysis');
  const [activeCheckResultTab, setActiveCheckResultTab] = useState<RejectionCheckResultTab>('rejection');
  const [activeResultBidDocumentId, setActiveResultBidDocumentId] = useState('all');
  const [invalidBidAndRejectionItems, setInvalidBidAndRejectionItems] = useState<RejectionExtractionState>(() => createEmptyExtractionState());
  const [rejectionCheckResult, setRejectionCheckResult] = useState<RejectionCheckResultState>(() => createEmptyRejectionCheckResultState());
  const [typoCheckResult, setTypoCheckResult] = useState<TypoCheckResultState>(() => createEmptyTypoCheckResultState());
  const [logicCheckResult, setLogicCheckResult] = useState<LogicCheckResultState>(() => createEmptyLogicCheckResultState());
  const [extractionTask, setExtractionTask] = useState<RejectionBackgroundTaskState | undefined>();
  const [checkTask, setCheckTask] = useState<RejectionBackgroundTaskState | undefined>();
  const [customCheckItems, setCustomCheckItems] = useState('');
  const [checkOptions, setCheckOptions] = useState<RejectionCheckOptions>(defaultCheckOptions);
  const [draftCheckOptions, setDraftCheckOptions] = useState<RejectionCheckOptions>(defaultCheckOptions);
  const [checkConfigDialogOpen, setCheckConfigDialogOpen] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [busy, setBusy] = useState<'technical-plan' | 'tender-upload' | 'bid-upload' | null>(null);
  const hydratedRef = useRef(false);
  const autoStartedSignatureRef = useRef('');
  const activeTaskTypesRef = useRef<Set<string> | null>(null);
  const { showToast } = useToast();
  const { showDocumentParseNotice } = useDocumentParseNotice();

  const activeTenderSourceDocument = tenderDocuments.find((document) => document.id === activeDocumentTab) || null;
  const activeBidDocument = bidDocuments.find((document) => document.id === activeDocumentTab) || null;
  const activeDocument = activeDocumentTab === 'tender' ? tenderDocument : activeTenderSourceDocument || activeBidDocument;
  const tenderSignature = useMemo(() => createDocumentSignature(tenderDocument), [tenderDocument]);
  const bidSignature = useMemo(() => createBidDocumentsSignature(bidDocuments), [bidDocuments]);
  const hasAnyDocument = Boolean(tenderDocument || bidDocuments.length);
  const checkOptionsChanged = checkOptions.typoCheck !== defaultCheckOptions.typoCheck
    || checkOptions.logicCheck !== defaultCheckOptions.logicCheck;
  const hasAnyWorkspaceData = Boolean(
    hasAnyDocument
    || invalidBidAndRejectionItems.content.trim()
    || rejectionCheckResult.status !== 'idle'
    || rejectionCheckResult.findings.length
    || typoCheckResult.status !== 'idle'
    || typoCheckResult.findings.length
    || logicCheckResult.status !== 'idle'
    || logicCheckResult.findings.length
    || extractionTask
    || checkTask
    || customCheckItems.trim()
    || checkOptionsChanged,
  );
  const canGoNext = Boolean(tenderDocument && bidDocuments.length);
  const activeIndex = steps.indexOf(step);
  const extractionRunning = invalidBidAndRejectionItems.status === 'running' || extractionTask?.status === 'running';
  const extractionMatchesTender = Boolean(tenderSignature && invalidBidAndRejectionItems.tenderSignature === tenderSignature);
  const visibleExtractionStatus = extractionMatchesTender ? invalidBidAndRejectionItems.status : 'idle';
  const visibleExtractionContent = extractionMatchesTender ? invalidBidAndRejectionItems.content : '';
  const hasCurrentExtraction = Boolean(
    visibleExtractionContent.trim(),
  );
  const resultSourceLabel = !extractionMatchesTender
    ? '等待解析'
    : invalidBidAndRejectionItems.source === 'technical-plan'
      ? '来自技术方案解析结果'
      : invalidBidAndRejectionItems.source === 'ai'
        ? '由废标项检查解析生成'
        : '等待解析';
  const activeCheckResult = checkResultTabs.find((tab) => tab.id === activeCheckResultTab) || checkResultTabs[0];
  const currentRejectionCheckInputSignature = useMemo(
    () => createRejectionCheckInputSignature(bidDocuments, visibleExtractionContent, customCheckItems),
    [bidDocuments, customCheckItems, visibleExtractionContent],
  );
  const rejectionCheckMatchesInput = Boolean(
    currentRejectionCheckInputSignature
    && rejectionCheckResult.inputSignature === currentRejectionCheckInputSignature,
  );
  const typoCheckMatchesInput = Boolean(
    bidSignature
    && typoCheckResult.inputSignature === bidSignature,
  );
  const logicCheckMatchesInput = Boolean(
    bidSignature
    && logicCheckResult.inputSignature === bidSignature,
  );
  const visibleRejectionCheckStatus: RejectionCheckRunStatus = rejectionCheckMatchesInput ? rejectionCheckResult.status : 'idle';
  const visibleRejectionFindings = rejectionCheckMatchesInput ? rejectionCheckResult.findings : [];
  const visibleTypoCheckStatus: RejectionCheckRunStatus = typoCheckMatchesInput ? typoCheckResult.status : 'idle';
  const visibleTypoFindings = typoCheckMatchesInput ? typoCheckResult.findings : [];
  const visibleLogicCheckStatus: RejectionCheckRunStatus = logicCheckMatchesInput ? logicCheckResult.status : 'idle';
  const visibleLogicFindings = logicCheckMatchesInput ? logicCheckResult.findings : [];
  const rejectionCheckRunning = rejectionCheckResult.status === 'running';
  const typoCheckRunning = typoCheckResult.status === 'running';
  const logicCheckRunning = logicCheckResult.status === 'running';
  const backgroundCheckRunning = checkTask?.status === 'running';
  const checkRunning = rejectionCheckRunning || typoCheckRunning || logicCheckRunning || backgroundCheckRunning;
  const hasExportableCurrentResult = useMemo(
    () => hasExportableRejectionResults({
      rejectionCheckResult,
      typoCheckResult,
      logicCheckResult,
      rejectionInputSignature: currentRejectionCheckInputSignature,
      bidSignature,
    }),
    [bidSignature, currentRejectionCheckInputSignature, logicCheckResult, rejectionCheckResult, typoCheckResult],
  );
  const customCheckItemsDisabled = extractionRunning || checkRunning;
  const hasStaleRejectionCheckResult = Boolean(
    currentRejectionCheckInputSignature
    && rejectionCheckResult.inputSignature
    && rejectionCheckResult.inputSignature !== currentRejectionCheckInputSignature
    && (rejectionCheckResult.findings.length || rejectionCheckResult.status !== 'idle'),
  );
  const hasStaleTypoCheckResult = Boolean(
    bidSignature
    && typoCheckResult.inputSignature
    && typoCheckResult.inputSignature !== bidSignature
    && (typoCheckResult.findings.length || typoCheckResult.status !== 'idle'),
  );
  const hasStaleLogicCheckResult = Boolean(
    bidSignature
    && logicCheckResult.inputSignature
    && logicCheckResult.inputSignature !== bidSignature
    && (logicCheckResult.findings.length || logicCheckResult.status !== 'idle'),
  );

  function applyWorkspaceState(state: RejectionCheckWorkspaceState, options: { syncViewState?: boolean } = {}) {
    const syncViewState = options.syncViewState !== false;
    setTenderDocument(state.tenderDocument || null);
    const nextTenderDocuments = Array.isArray(state.tenderDocuments) ? state.tenderDocuments : state.tenderDocument ? [state.tenderDocument] : [];
    setTenderDocuments(nextTenderDocuments);
    const nextBidDocuments = Array.isArray(state.bidDocuments) ? state.bidDocuments : [];
    setBidDocuments(nextBidDocuments);
    if (syncViewState) {
      const nextActiveDocumentTab = state.activeDocumentTab === 'tender'
        || nextTenderDocuments.some((document) => document.id === state.activeDocumentTab)
        || nextBidDocuments.some((document) => document.id === state.activeDocumentTab)
        ? state.activeDocumentTab
        : 'tender';
      setActiveDocumentTab(nextActiveDocumentTab);
      setStep(state.step === 'items' || state.step === 'results' ? state.step : 'documents');
      setActiveResultTab(state.activeResultTab === 'custom' ? 'custom' : 'analysis');
      setActiveCheckResultTab(checkResultTabs.some((tab) => tab.id === state.activeCheckResultTab) ? state.activeCheckResultTab as RejectionCheckResultTab : 'rejection');
    }
    setInvalidBidAndRejectionItems(normalizeExtractionState({
      ...(state.invalidBidAndRejectionItems || {}),
      content: stripTripleQuoteWrapper(state.invalidBidAndRejectionItems?.content || ''),
    }));
    setRejectionCheckResult(normalizeRejectionCheckResultState(state.rejectionCheckResult));
    setTypoCheckResult(normalizeTypoCheckResultState(state.typoCheckResult));
    setLogicCheckResult(normalizeLogicCheckResultState(state.logicCheckResult));
    setExtractionTask(normalizeBackgroundTaskState(state.extractionTask));
    setCheckTask(normalizeBackgroundTaskState(state.checkTask));
    setCustomCheckItems(typeof state.customCheckItems === 'string' ? state.customCheckItems : '');
    const nextOptions = normalizeCheckOptions(state.checkOptions);
    setCheckOptions(nextOptions);
    setDraftCheckOptions(nextOptions);
  }

  function persistRejectionState(partial: Partial<RejectionCheckWorkspaceState>, fallbackMessage: string) {
    void window.yibiao?.rejectionCheck.updateState(partial)
      .catch((error) => {
        showToast(error instanceof Error ? error.message : fallbackMessage, 'error');
      });
  }

  useEffect(() => {
    let canceled = false;

    void window.yibiao?.rejectionCheck.loadState()
      .then((state) => {
        if (canceled || !state) return;
        applyWorkspaceState(state);
      })
      .catch((error) => {
        showToast(error instanceof Error ? error.message : '读取废标项检查缓存失败', 'error');
      })
      .finally(() => {
        if (!canceled) {
          hydratedRef.current = true;
          if (activeTaskTypesRef.current) {
            markStaleTasksWithoutActive(activeTaskTypesRef.current);
          }
        }
      });

    return () => {
      canceled = true;
    };
  }, [showToast]);

  useEffect(() => {
    if (!hydratedRef.current) return;

    void window.yibiao?.rejectionCheck.saveUiState({
      activeDocumentTab,
      step,
      activeResultTab,
      activeCheckResultTab,
      customCheckItems,
      checkOptions,
    })
      .catch((error) => {
        showToast(error instanceof Error ? error.message : '保存废标项检查页面状态失败', 'error');
      });
  }, [activeCheckResultTab, activeDocumentTab, activeResultTab, checkOptions, customCheckItems, showToast, step]);

  useEffect(() => {
    if (!window.yibiao?.tasks) {
      return;
    }

    const unsubscribe = window.yibiao.tasks.onTaskEvent<unknown, RejectionCheckWorkspaceState>((event) => {
      if (event.rejectionCheck) {
        applyWorkspaceState(event.rejectionCheck, { syncViewState: false });
      }
    });

    void window.yibiao.tasks.getActiveTasks()
      .then((tasks) => {
        const activeTypes = new Set((Array.isArray(tasks) ? tasks : [])
          .map((task) => {
            const type = task && typeof task === 'object' ? (task as { type?: string }).type : '';
            return typeof type === 'string' ? type : '';
          }));
        activeTaskTypesRef.current = activeTypes;
        if (hydratedRef.current) {
          markStaleTasksWithoutActive(activeTypes);
        }
      })
      .catch((error) => {
        console.warn('获取废标项检查后台任务状态失败', error);
      });

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!hydratedRef.current || (!extractionRunning && !checkRunning)) return undefined;
    let active = true;
    let refreshing = false;

    const refreshRunningTasks = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const next = await window.yibiao?.rejectionCheck.loadState();
        if (!active || !next) return;

        const nextExtractionTask = normalizeBackgroundTaskState(next.extractionTask as RejectionBackgroundTaskState | undefined);
        const nextCheckTask = normalizeBackgroundTaskState(next.checkTask as RejectionBackgroundTaskState | undefined);
        setExtractionTask((current) => {
          if (!current || current.task_id !== nextExtractionTask?.task_id) return current;
          const currentUpdatedAt = Date.parse(current.updated_at);
          const nextUpdatedAt = Date.parse(nextExtractionTask.updated_at);
          return Number.isFinite(currentUpdatedAt) && Number.isFinite(nextUpdatedAt) && nextUpdatedAt < currentUpdatedAt
            ? current
            : nextExtractionTask;
        });
        setCheckTask((current) => {
          if (!current || current.task_id !== nextCheckTask?.task_id) return current;
          const currentUpdatedAt = Date.parse(current.updated_at);
          const nextUpdatedAt = Date.parse(nextCheckTask.updated_at);
          return Number.isFinite(currentUpdatedAt) && Number.isFinite(nextUpdatedAt) && nextUpdatedAt < currentUpdatedAt
            ? current
            : nextCheckTask;
        });

        if (nextExtractionTask
          && extractionTask?.task_id === nextExtractionTask.task_id
          && nextExtractionTask.status !== 'running'
          && extractionRunning
          && !(Number.isFinite(Date.parse(extractionTask.updated_at))
            && Number.isFinite(Date.parse(nextExtractionTask.updated_at))
            && Date.parse(nextExtractionTask.updated_at) < Date.parse(extractionTask.updated_at))) {
          setInvalidBidAndRejectionItems(normalizeExtractionState(next.invalidBidAndRejectionItems as RejectionExtractionState | undefined));
        }
        if (nextCheckTask
          && checkTask?.task_id === nextCheckTask.task_id
          && nextCheckTask.status !== 'running'
          && checkRunning
          && !(Number.isFinite(Date.parse(checkTask.updated_at))
            && Number.isFinite(Date.parse(nextCheckTask.updated_at))
            && Date.parse(nextCheckTask.updated_at) < Date.parse(checkTask.updated_at))) {
          setRejectionCheckResult(normalizeRejectionCheckResultState(next.rejectionCheckResult as RejectionCheckResultState | undefined));
          setTypoCheckResult(normalizeTypoCheckResultState(next.typoCheckResult as TypoCheckResultState | undefined));
          setLogicCheckResult(normalizeLogicCheckResultState(next.logicCheckResult as LogicCheckResultState | undefined));
        }
      } catch {
        // SSE remains the primary channel. A later poll retries the persisted state read.
      } finally {
        refreshing = false;
      }
    };

    void refreshRunningTasks();
    const timer = window.setInterval(() => { void refreshRunningTasks(); }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [checkRunning, checkTask?.task_id, extractionRunning, extractionTask?.task_id]);

  useEffect(() => {
    if (activeResultBidDocumentId !== 'all' && !bidDocuments.some((document) => document.id === activeResultBidDocumentId)) {
      setActiveResultBidDocumentId('all');
    }
  }, [activeResultBidDocumentId, bidDocuments]);

  useEffect(() => {
    if (!hydratedRef.current || step !== 'items' || !tenderDocument || !tenderSignature) {
      return;
    }

    if (extractionRunning) {
      return;
    }

    void prepareInvalidBidAndRejectionItems(false);
  }, [extractionRunning, invalidBidAndRejectionItems.content, invalidBidAndRejectionItems.source, invalidBidAndRejectionItems.tenderSignature, step, tenderDocument, tenderSignature]);

  async function importParsedDocument(role: RejectionDocumentRole) {
    const documentLabel = documentLabels[role];
    try {
      const importer = window.yibiao?.rejectionCheck.importDocument;
      if (typeof importer !== 'function') {
        throw new Error('文件解析接口尚未加载，请重启应用后重试');
      }

      setBusy(role === 'tender' ? 'tender-upload' : 'bid-upload');
      const result = await importer(role);

      if (!result?.success) {
        const message = result?.message || `未选择${documentLabel}`;
        if (isLibreOfficeRequiredMessage(message)) {
          showDocumentParseNotice(message);
          return;
        }
        showToast(message, message === '已取消选择' || message.startsWith('已跳过') ? 'info' : 'error');
        return;
      }

      applyWorkspaceState(result.state);
      showToast(result.message || `${documentLabel}已解析`, 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : `${documentLabel}解析失败`;
      if (isLibreOfficeRequiredMessage(message)) {
        showDocumentParseNotice(message);
        return;
      }
      showToast(message, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function readTenderFromTechnicalPlan() {
    if (!window.yibiao?.rejectionCheck?.importTenderFromTechnicalPlan) {
      showToast('废标项检查缓存接口尚未加载，请重启应用后重试', 'error');
      return;
    }

    try {
      setBusy('technical-plan');
      const result = await window.yibiao.rejectionCheck.importTenderFromTechnicalPlan();
      if (!result?.success) {
        showToast(result?.message || '技术方案中暂无可读取的招标文件正文', 'info');
        return;
      }

      applyWorkspaceState(result.state);
      showToast(result.message || '已从技术方案读取招标文件', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取技术方案招标文件失败', 'error');
    } finally {
      setBusy(null);
    }
  }

  function removeDocument(role: RejectionDocumentRole, documentId?: string) {
    void window.yibiao?.rejectionCheck.removeDocument(role, documentId)
      .then((state) => {
        applyWorkspaceState({ ...state, step: role === 'tender' && step === 'items' ? 'documents' : state.step });
      })
      .catch((error) => {
        showToast(error instanceof Error ? error.message : `移除${documentLabels[role]}失败`, 'error');
      });
  }

  async function prepareInvalidBidAndRejectionItems(force: boolean) {
    if (!tenderDocument || !tenderSignature) {
      showToast('请先准备招标文件', 'info');
      return;
    }

    if (!force) {
      if (hasCurrentExtraction) {
        return;
      }

      if (autoStartedSignatureRef.current === tenderSignature) {
        return;
      }

    }

    void startInvalidBidAndRejectionItemsExtraction(tenderSignature);
  }

  async function startInvalidBidAndRejectionItemsExtraction(signature: string) {
    if (!tenderDocument) {
      showToast('请先准备招标文件', 'info');
      return;
    }

    autoStartedSignatureRef.current = signature;
    const startedAt = new Date().toISOString();
    const nextExtractionState: RejectionExtractionState = {
      status: 'running',
      content: '',
      source: 'ai',
      tenderSignature: signature,
      updatedAt: startedAt,
    };
    const nextExtractionTask: RejectionBackgroundTaskState = {
      task_id: `local-${Date.now()}`,
      type: 'rejection-items-extraction',
      status: 'running',
      progress: 5,
      logs: ['正在启动无效与废标项解析任务。'],
      started_at: startedAt,
      updated_at: startedAt,
    };
    const emptyRejectionCheckResult = createEmptyRejectionCheckResultState();

    setInvalidBidAndRejectionItems(nextExtractionState);
    setRejectionCheckResult(emptyRejectionCheckResult);
    setExtractionTask(nextExtractionTask);
    setCheckTask(undefined);

    try {
      const starter = window.yibiao?.tasks.startRejectionItemsExtraction;
      if (typeof starter !== 'function') {
        throw new Error('后台任务接口尚未加载，请重启应用后重试');
      }

      await starter({ tenderSignature: signature });
      showToast('无效与废标项解析任务已在后台启动', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '启动无效与废标项解析失败';
      setInvalidBidAndRejectionItems({
        status: 'error',
        content: '',
        error: message,
        source: 'ai',
        tenderSignature: signature,
        updatedAt: new Date().toISOString(),
      });
      setExtractionTask((prev) => prev ? { ...prev, status: 'error', progress: 100, error: message, logs: [message], updated_at: new Date().toISOString() } : prev);
      showToast(message, 'error');
    }
  }

  function resetWorkspace() {
    autoStartedSignatureRef.current = '';
    setStep('documents');
    setTenderDocument(null);
    setTenderDocuments([]);
    setBidDocuments([]);
    setActiveDocumentTab('tender');
    setActiveResultBidDocumentId('all');
    setActiveResultTab('analysis');
    setActiveCheckResultTab('rejection');
    setInvalidBidAndRejectionItems(createEmptyExtractionState());
    setRejectionCheckResult(createEmptyRejectionCheckResultState());
    setTypoCheckResult(createEmptyTypoCheckResultState());
    setLogicCheckResult(createEmptyLogicCheckResultState());
    setExtractionTask(undefined);
    setCheckTask(undefined);
    setCustomCheckItems('');
    setCheckOptions(defaultCheckOptions);
    setDraftCheckOptions(defaultCheckOptions);
    setCheckConfigDialogOpen(false);
    void window.yibiao?.rejectionCheck.clear()
      .then((result) => {
        if (result?.state) applyWorkspaceState(result.state);
        showToast('已重置废标项检查文件', 'success');
      })
      .catch((error) => {
        showToast(error instanceof Error ? error.message : '清空废标项检查缓存失败', 'error');
      });
  }

  const exportCheckResultsExcel = async () => {
    const exporter = window.yibiao?.rejectionCheck?.exportExcel;
    if (typeof exporter !== 'function') {
      showToast('废标检查结果导出接口尚未加载，请重启应用后重试', 'error');
      return;
    }
    setExportingExcel(true);
    try {
      const { blob, fileName } = await exporter({
        rejectionInputSignature: currentRejectionCheckInputSignature,
        bidSignature,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      showToast('废标检查结果已开始下载', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '废标检查结果导出失败', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  function openCheckConfigDialog() {
    setDraftCheckOptions(checkOptions);
    setCheckConfigDialogOpen(true);
  }

  function applyCheckOptions(options: RejectionCheckOptions) {
    setCheckOptions(options);
    if (!isCheckResultTabEnabled(activeCheckResultTab, options)) {
      setActiveCheckResultTab('rejection');
    }
  }

  function saveCheckOptions() {
    const nextOptions = normalizeCheckOptions(draftCheckOptions);
    applyCheckOptions(nextOptions);
    setCheckConfigDialogOpen(false);
    showToast('检查配置已保存', 'success');
  }

  async function startChecks(options: RejectionCheckOptions = checkOptions, runOptions: RejectionCheckOptions = options) {
    if (checkRunning) {
      return;
    }

    if (!bidDocuments.length || !bidSignature) {
      showToast('请先准备至少一份投标文件', 'info');
      return;
    }

    if (runOptions.rejectionCheck && (visibleExtractionStatus !== 'success' || !visibleExtractionContent.trim())) {
      showToast('请先完成无效与废标项解析', 'info');
      setStep('items');
      return;
    }

    if (runOptions.rejectionCheck && !currentRejectionCheckInputSignature) {
      showToast('检查输入不完整，请确认投标文件和检查项', 'info');
      return;
    }

    if (!runOptions.rejectionCheck && !runOptions.typoCheck && !runOptions.logicCheck) {
      showToast('请至少启用一种检查', 'info');
      return;
    }

    const nextActiveCheckResultTab: RejectionCheckResultTab = runOptions.rejectionCheck ? 'rejection' : runOptions.typoCheck ? 'typo' : 'logic';
    setActiveCheckResultTab(nextActiveCheckResultTab);
    setActiveResultBidDocumentId('all');
    const startedAt = new Date().toISOString();
    const nextRejectionCheckResult: RejectionCheckResultState = runOptions.rejectionCheck
      ? {
          status: 'running',
          findings: [],
          inputSignature: currentRejectionCheckInputSignature,
          progressMessage: '第一轮：正在分析检查范围。',
          updatedAt: startedAt,
        }
      : rejectionCheckResult;
    const nextTypoCheckResult: TypoCheckResultState = runOptions.typoCheck
      ? {
          status: 'running',
          findings: [],
          inputSignature: bidSignature,
          progressMessage: '正在识别错别字候选。',
          updatedAt: startedAt,
        }
      : typoCheckResult;
    const nextLogicCheckResult: LogicCheckResultState = runOptions.logicCheck
      ? {
          status: 'running',
          findings: [],
          inputSignature: bidSignature,
          progressMessage: '正在检查逻辑谬误。',
          updatedAt: startedAt,
        }
      : logicCheckResult;
    const nextCheckTask: RejectionBackgroundTaskState = {
      task_id: `local-${Date.now()}`,
      type: 'rejection-check-run',
      status: 'running',
      progress: 5,
      logs: ['正在启动检查任务。'],
      started_at: startedAt,
      updated_at: startedAt,
    };

    if (runOptions.rejectionCheck) {
      setRejectionCheckResult(nextRejectionCheckResult);
    }

    if (runOptions.typoCheck) {
      setTypoCheckResult(nextTypoCheckResult);
    }

    if (runOptions.logicCheck) {
      setLogicCheckResult(nextLogicCheckResult);
    }

    setCheckTask(nextCheckTask);

    try {
      const starter = window.yibiao?.tasks.startRejectionCheck;
      if (typeof starter !== 'function') {
        throw new Error('后台任务接口尚未加载，请重启应用后重试');
      }

      await window.yibiao?.rejectionCheck.saveUiState({
        activeCheckResultTab: nextActiveCheckResultTab,
        customCheckItems,
        checkOptions: options,
      });

      await starter({
        checkOptions: options,
        runOptions,
        customCheckItems,
      });
      showToast('检查任务已在后台启动', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '启动检查任务失败';
      if (runOptions.rejectionCheck) {
        setRejectionCheckResult((prev) => prev.inputSignature === currentRejectionCheckInputSignature
          ? { ...prev, status: 'error', error: message, progressMessage: message, updatedAt: new Date().toISOString() }
          : prev);
      }
      if (runOptions.typoCheck) {
        setTypoCheckResult((prev) => prev.inputSignature === bidSignature
          ? { ...prev, status: 'error', error: message, progressMessage: message, updatedAt: new Date().toISOString() }
          : prev);
      }
      if (runOptions.logicCheck) {
        setLogicCheckResult((prev) => prev.inputSignature === bidSignature
          ? { ...prev, status: 'error', error: message, progressMessage: message, updatedAt: new Date().toISOString() }
          : prev);
      }
      setCheckTask((prev) => prev ? { ...prev, status: 'error', error: message, progress: 100, updated_at: new Date().toISOString() } : prev);
      showToast(message, 'error');
    }
  }

  function startCheckWithOptions() {
    const nextOptions = normalizeCheckOptions(draftCheckOptions);
    applyCheckOptions(nextOptions);
    setCheckConfigDialogOpen(false);
    void startChecks(nextOptions);
  }

  function retrySingleCheck(tabId: RejectionCheckResultTab) {
    void startChecks(checkOptions, {
      rejectionCheck: tabId === 'rejection',
      typoCheck: tabId === 'typo',
      logicCheck: tabId === 'logic',
    });
  }

  function toggleFinding(findingId: string) {
    const next = {
      ...rejectionCheckResult,
      activeFindingId: rejectionCheckResult.activeFindingId === findingId ? undefined : findingId,
      updatedAt: new Date().toISOString(),
    };
    setRejectionCheckResult(next);
    persistRejectionState({ rejectionCheckResult: next }, '保存废标项结果状态失败');
  }

  function deleteFinding(findingId: string) {
    const findings = rejectionCheckResult.findings.filter((item) => item.id !== findingId);
    const next = {
      ...rejectionCheckResult,
      findings,
      activeFindingId: rejectionCheckResult.activeFindingId === findingId ? undefined : rejectionCheckResult.activeFindingId,
      progressMessage: findings.length ? `保留 ${findings.length} 个需复核风险项` : '所有风险项已处理',
      updatedAt: new Date().toISOString(),
    };
    setRejectionCheckResult(next);
    persistRejectionState({ rejectionCheckResult: next }, '保存废标项结果状态失败');
  }

  function toggleTypoFinding(findingId: string) {
    const next = {
      ...typoCheckResult,
      activeFindingId: typoCheckResult.activeFindingId === findingId ? undefined : findingId,
      updatedAt: new Date().toISOString(),
    };
    setTypoCheckResult(next);
    persistRejectionState({ typoCheckResult: next }, '保存错别字结果状态失败');
  }

  function deleteTypoFinding(findingId: string) {
    const findings = typoCheckResult.findings.filter((item) => item.id !== findingId);
    const next = {
      ...typoCheckResult,
      findings,
      activeFindingId: typoCheckResult.activeFindingId === findingId ? undefined : typoCheckResult.activeFindingId,
      progressMessage: findings.length ? `保留 ${findings.length} 个疑似错别字` : '所有错别字项已处理',
      updatedAt: new Date().toISOString(),
    };
    setTypoCheckResult(next);
    persistRejectionState({ typoCheckResult: next }, '保存错别字结果状态失败');
  }

  async function copyTypoOriginal(finding: TypoCheckFinding) {
    try {
      await navigator.clipboard.writeText(finding.originalExcerpt);
      showToast('已复制原文', 'success');
    } catch {
      showToast('复制原文失败', 'error');
    }
  }

  async function copyTypoWrong(finding: TypoCheckFinding) {
    try {
      await navigator.clipboard.writeText(finding.wrongText);
      showToast('已复制错字', 'success');
    } catch {
      showToast('复制错字失败', 'error');
    }
  }

  function toggleLogicFinding(findingId: string) {
    const next = {
      ...logicCheckResult,
      activeFindingId: logicCheckResult.activeFindingId === findingId ? undefined : findingId,
      updatedAt: new Date().toISOString(),
    };
    setLogicCheckResult(next);
    persistRejectionState({ logicCheckResult: next }, '保存逻辑谬误结果状态失败');
  }

  function deleteLogicFinding(findingId: string) {
    const findings = logicCheckResult.findings.filter((item) => item.id !== findingId);
    const next = {
      ...logicCheckResult,
      findings,
      activeFindingId: logicCheckResult.activeFindingId === findingId ? undefined : logicCheckResult.activeFindingId,
      progressMessage: findings.length ? `保留 ${findings.length} 个逻辑问题` : '所有逻辑问题已处理',
      updatedAt: new Date().toISOString(),
    };
    setLogicCheckResult(next);
    persistRejectionState({ logicCheckResult: next }, '保存逻辑谬误结果状态失败');
  }

  function markStaleTasksWithoutActive(activeTypes: Set<string>) {
    if (!activeTypes.has('rejection-items-extraction')) {
      markStaleExtractionTask();
    }
    if (!activeTypes.has('rejection-check-run')) {
      markStaleCheckTask();
    }
  }

  function markStaleExtractionTask() {
    setInvalidBidAndRejectionItems((prev) => prev.status === 'running'
      ? {
          ...prev,
          status: 'error',
          error: '上次解析未完成，请重新解析',
          updatedAt: new Date().toISOString(),
        }
      : prev);
    setExtractionTask((prev) => prev?.status === 'running'
      ? {
          ...prev,
          status: 'error',
          progress: 100,
          error: '上次解析未完成，请重新解析',
          logs: ['上次解析未完成，请重新解析。'],
          updated_at: new Date().toISOString(),
        }
      : prev);
  }

  function markStaleCheckTask() {
    const staleMessage = '上次检查未完成，请重新检查';
    const markResult = <T extends RejectionCheckResultState | TypoCheckResultState | LogicCheckResultState>(prev: T): T => (prev.status === 'running'
      ? {
          ...prev,
          status: 'error',
          error: staleMessage,
          progressMessage: staleMessage,
          updatedAt: new Date().toISOString(),
        }
      : prev);
    setRejectionCheckResult(markResult);
    setTypoCheckResult(markResult);
    setLogicCheckResult(markResult);
    setCheckTask((prev) => prev?.status === 'running'
      ? {
          ...prev,
          status: 'error',
          progress: 100,
          error: staleMessage,
          logs: [staleMessage],
          updated_at: new Date().toISOString(),
        }
      : prev);
  }

  function switchStep(nextStep: RejectionCheckStep) {
    if (nextStep === 'items' && !canGoNext) {
      showToast('请先准备招标文件和投标文件', 'info');
      return;
    }
    setStep(nextStep);
  }

  function goToOffset(offset: number) {
    const nextStep = steps[activeIndex + offset];
    if (nextStep) {
      switchStep(nextStep);
    }
  }

  const hasVisibleCheckResult = visibleRejectionCheckStatus === 'success'
    || visibleRejectionCheckStatus === 'error'
    || visibleTypoCheckStatus === 'success'
    || visibleTypoCheckStatus === 'error'
    || visibleLogicCheckStatus === 'success'
    || visibleLogicCheckStatus === 'error';
  const checkActionLabel = checkRunning
    ? '检查中...'
    : hasVisibleCheckResult
      ? '重新检查'
      : '开始检查';
  const rejectionCheckSummaryText = visibleRejectionCheckStatus === 'running'
    ? rejectionCheckResult.progressMessage || 'AI 正在检查投标文件。'
    : visibleRejectionCheckStatus === 'error'
      ? rejectionCheckResult.error || '废标项检查失败，请重新检查。'
      : visibleRejectionCheckStatus === 'success'
        ? visibleRejectionFindings.length
          ? `发现 ${visibleRejectionFindings.length} 个需要复核的风险项。`
          : '暂未发现符合条件的废标项风险。'
          : hasStaleRejectionCheckResult
            ? '检查输入已变化，请重新检查以刷新结果。'
            : '点击开始检查后展示废标项检查结果。';
  const typoCheckSummaryText = visibleTypoCheckStatus === 'running'
    ? typoCheckResult.progressMessage || 'AI 正在识别并校验错别字。'
    : visibleTypoCheckStatus === 'error'
      ? typoCheckResult.error || '错别字检查失败，请重新检查。'
      : visibleTypoCheckStatus === 'success'
        ? visibleTypoFindings.length
          ? `发现 ${visibleTypoFindings.length} 个疑似错别字。`
          : '暂未发现明确错别字。'
        : hasStaleTypoCheckResult
          ? '投标文件已变化，请重新检查以刷新结果。'
          : '点击开始检查后展示错别字检查结果。';
  const logicCheckSummaryText = visibleLogicCheckStatus === 'running'
    ? logicCheckResult.progressMessage || 'AI 正在检查逻辑谬误。'
    : visibleLogicCheckStatus === 'error'
      ? logicCheckResult.error || '逻辑谬误检查失败，请重新检查。'
      : visibleLogicCheckStatus === 'success'
        ? visibleLogicFindings.length
          ? `发现 ${visibleLogicFindings.length} 个逻辑问题。`
          : '暂未发现明确逻辑谬误。'
        : hasStaleLogicCheckResult
          ? '投标文件已变化，请重新检查以刷新结果。'
          : '点击开始检查后展示逻辑谬误检查结果。';

  function renderDisabledCheckContent(label: string) {
    return (
      <div className={FINDING_EMPTY_CLASS}>
        <strong className={EMPTY_STATE_TITLE_CLASS}>{label}已关闭</strong>
        <p className={EMPTY_STATE_TEXT_CLASS}>可在右上角检查配置中重新启用。</p>
      </div>
    );
  }

  function filterFindingsByActiveBid<T extends { bidDocumentId: string }>(findings: T[]) {
    return activeResultBidDocumentId === 'all'
      ? findings
      : findings.filter((finding) => finding.bidDocumentId === activeResultBidDocumentId);
  }

  function groupFindingsByBid<T extends { bidDocumentId: string }>(findings: T[]) {
    const filteredFindings = filterFindingsByActiveBid(findings);
    if (activeResultBidDocumentId !== 'all') {
      const document = bidDocuments.find((item) => item.id === activeResultBidDocumentId);
      return document ? [{ document, findings: filteredFindings }] : [];
    }
    return bidDocuments
      .map((document) => ({ document, findings: filteredFindings.filter((finding) => finding.bidDocumentId === document.id) }))
      .filter((group) => group.findings.length > 0);
  }

  function renderBidResultFilter(findings: Array<{ bidDocumentId: string }>) {
    const counts = new Map<string, number>();
    findings.forEach((finding) => counts.set(finding.bidDocumentId, (counts.get(finding.bidDocumentId) || 0) + 1));
    return (
      <div className={BID_FILTER_CLASS} role="tablist" aria-label="按投标文件筛选结果">
        <button
          type="button"
          className={cn(BID_FILTER_BUTTON_BASE_CLASS, activeResultBidDocumentId === 'all' ? BID_FILTER_BUTTON_ACTIVE_CLASS : BID_FILTER_BUTTON_CLASS)}
          onClick={() => setActiveResultBidDocumentId('all')}
        >
          全部 <span className={BID_FILTER_COUNT_CLASS}>{findings.length}</span>
        </button>
        {bidDocuments.map((document, index) => (
          <button
            type="button"
            key={document.id}
            className={cn(BID_FILTER_BUTTON_BASE_CLASS, activeResultBidDocumentId === document.id ? BID_FILTER_BUTTON_ACTIVE_CLASS : BID_FILTER_BUTTON_CLASS)}
            onClick={() => setActiveResultBidDocumentId(document.id)}
            title={document.fileName}
          >
            {`投标文件${index + 1}`} <span className={BID_FILTER_COUNT_CLASS}>{counts.get(document.id) || 0}</span>
          </button>
        ))}
      </div>
    );
  }

  function renderRejectionFindingGroups(findings: RejectionCheckFinding[]) {
    const groups = groupFindingsByBid(findings);
    return (
      <div className={FINDING_LIST_CLASS}>
        {groups.map((group) => (
          <section className={FINDING_GROUP_CLASS} key={group.document.id}>
            {activeResultBidDocumentId === 'all' && (
              <div className={FINDING_GROUP_HEAD_CLASS}>
                <strong className="text-ink">{getBidDocumentLabel(bidDocuments, group.document.id)}</strong>
                <span className="truncate">{group.document.fileName} · {group.findings.length} 个风险项</span>
              </div>
            )}
            {group.findings.map((finding) => (
              <RejectionFindingItem
                key={finding.id}
                finding={finding}
                bidLabel={getBidDocumentLabel(bidDocuments, finding.bidDocumentId)}
                expanded={rejectionCheckResult.activeFindingId === finding.id}
                onToggle={() => toggleFinding(finding.id)}
                onDelete={() => deleteFinding(finding.id)}
              />
            ))}
          </section>
        ))}
      </div>
    );
  }

  function renderTypoFindingGroups(findings: TypoCheckFinding[]) {
    const groups = groupFindingsByBid(findings);
    return (
      <div className={FINDING_LIST_CLASS}>
        {groups.map((group) => (
          <section className={FINDING_GROUP_CLASS} key={group.document.id}>
            {activeResultBidDocumentId === 'all' && (
              <div className={FINDING_GROUP_HEAD_CLASS}>
                <strong className="text-ink">{getBidDocumentLabel(bidDocuments, group.document.id)}</strong>
                <span className="truncate">{group.document.fileName} · {group.findings.length} 个错别字</span>
              </div>
            )}
            {group.findings.map((finding) => (
              <TypoFindingItem
                key={finding.id}
                finding={finding}
                bidLabel={getBidDocumentLabel(bidDocuments, finding.bidDocumentId)}
                expanded={typoCheckResult.activeFindingId === finding.id}
                onToggle={() => toggleTypoFinding(finding.id)}
                onDelete={() => deleteTypoFinding(finding.id)}
                onCopyOriginal={() => void copyTypoOriginal(finding)}
                onCopyWrong={() => void copyTypoWrong(finding)}
              />
            ))}
          </section>
        ))}
      </div>
    );
  }

  function renderLogicFindingGroups(findings: LogicCheckFinding[]) {
    const groups = groupFindingsByBid(findings);
    return (
      <div className={FINDING_LIST_CLASS}>
        {groups.map((group) => (
          <section className={FINDING_GROUP_CLASS} key={group.document.id}>
            {activeResultBidDocumentId === 'all' && (
              <div className={FINDING_GROUP_HEAD_CLASS}>
                <strong className="text-ink">{getBidDocumentLabel(bidDocuments, group.document.id)}</strong>
                <span className="truncate">{group.document.fileName} · {group.findings.length} 个逻辑问题</span>
              </div>
            )}
            {group.findings.map((finding) => (
              <LogicFindingItem
                key={finding.id}
                finding={finding}
                bidLabel={getBidDocumentLabel(bidDocuments, finding.bidDocumentId)}
                expanded={logicCheckResult.activeFindingId === finding.id}
                onToggle={() => toggleLogicFinding(finding.id)}
                onDelete={() => deleteLogicFinding(finding.id)}
              />
            ))}
          </section>
        ))}
      </div>
    );
  }

  function renderTypoCheckContent() {
    if (!checkOptions.typoCheck) {
      return renderDisabledCheckContent('错别字检查');
    }

    return (
      <>
        <div className={CHECK_SUMMARY_CLASS}>
          <div>
            <span className={SECTION_KICKER_CLASS}>错别字检查</span>
            <h3 className={CHECK_SUMMARY_TITLE_CLASS}>{visibleTypoCheckStatus === 'running' ? '正在检查错别字' : '错别字检查结果'}</h3>
            <p className={CHECK_SUMMARY_TEXT_CLASS}>{typoCheckSummaryText}</p>
          </div>
          <div className={cn(RESULT_STATUS_CLASS, RESULT_STATUS_TONE_CLASS[visibleTypoCheckStatus])}>
            <span className={RESULT_STATUS_TITLE_CLASS}>{checkRunStatusLabels[visibleTypoCheckStatus]}</span>
            <small className={RESULT_STATUS_DESC_CLASS}>{visibleTypoCheckStatus === 'success' ? `${visibleTypoFindings.length} 个错别字` : typoCheckResult.progressMessage || '等待执行'}</small>
          </div>
        </div>
        {renderBidResultFilter(visibleTypoFindings)}

        {visibleTypoCheckStatus === 'running' ? (
          <div className={FINDING_EMPTY_CLASS}>
            <strong className={EMPTY_STATE_TITLE_CLASS}>AI 正在检查错别字</strong>
            <p className={EMPTY_STATE_TEXT_CLASS}>{typoCheckResult.progressMessage || '正在识别候选并校验原文位置。'}</p>
          </div>
        ) : visibleTypoCheckStatus === 'error' ? (
          <div className={FINDING_EMPTY_CLASS}>
            <strong className={EMPTY_STATE_TITLE_CLASS}>{typoCheckResult.error || '错别字检查失败'}</strong>
            <p className={EMPTY_STATE_TEXT_CLASS}>请确认模型配置可用，或重新检查当前投标文件。</p>
            <Button variant="secondary" size="lg" onClick={() => retrySingleCheck('typo')} disabled={checkRunning || extractionRunning || !bidDocuments.length}>
              重新检查错别字
            </Button>
          </div>
        ) : filterFindingsByActiveBid(visibleTypoFindings).length ? (
          renderTypoFindingGroups(visibleTypoFindings)
        ) : (
          <div className={FINDING_EMPTY_CLASS}>
            <strong className={EMPTY_STATE_TITLE_CLASS}>{visibleTypoCheckStatus === 'success' ? '暂未发现错别字' : hasStaleTypoCheckResult ? '投标文件已变化' : '等待错别字检查'}</strong>
            <p className={EMPTY_STATE_TEXT_CLASS}>{typoCheckSummaryText}</p>
          </div>
        )}
      </>
    );
  }

  function renderLogicCheckContent() {
    if (!checkOptions.logicCheck) {
      return renderDisabledCheckContent('逻辑谬误检查');
    }

    return (
      <>
        <div className={CHECK_SUMMARY_CLASS}>
          <div>
            <span className={SECTION_KICKER_CLASS}>逻辑谬误检查</span>
            <h3 className={CHECK_SUMMARY_TITLE_CLASS}>{visibleLogicCheckStatus === 'running' ? '正在检查逻辑谬误' : '逻辑谬误检查结果'}</h3>
            <p className={CHECK_SUMMARY_TEXT_CLASS}>{logicCheckSummaryText}</p>
          </div>
          <div className={cn(RESULT_STATUS_CLASS, RESULT_STATUS_TONE_CLASS[visibleLogicCheckStatus])}>
            <span className={RESULT_STATUS_TITLE_CLASS}>{checkRunStatusLabels[visibleLogicCheckStatus]}</span>
            <small className={RESULT_STATUS_DESC_CLASS}>{visibleLogicCheckStatus === 'success' ? `${visibleLogicFindings.length} 个逻辑问题` : logicCheckResult.progressMessage || '等待执行'}</small>
          </div>
        </div>
        {renderBidResultFilter(visibleLogicFindings)}

        {visibleLogicCheckStatus === 'running' ? (
          <div className={FINDING_EMPTY_CLASS}>
            <strong className={EMPTY_STATE_TITLE_CLASS}>AI 正在检查逻辑谬误</strong>
            <p className={EMPTY_STATE_TEXT_CLASS}>{logicCheckResult.progressMessage || '正在检查句子逻辑漏洞和全文前后不一致。'}</p>
          </div>
        ) : visibleLogicCheckStatus === 'error' ? (
          <div className={FINDING_EMPTY_CLASS}>
            <strong className={EMPTY_STATE_TITLE_CLASS}>{logicCheckResult.error || '逻辑谬误检查失败'}</strong>
            <p className={EMPTY_STATE_TEXT_CLASS}>请确认模型配置可用，或重新检查当前投标文件。</p>
            <Button variant="secondary" size="lg" onClick={() => retrySingleCheck('logic')} disabled={checkRunning || extractionRunning || !bidDocuments.length}>
              重新检查逻辑谬误
            </Button>
          </div>
        ) : filterFindingsByActiveBid(visibleLogicFindings).length ? (
          renderLogicFindingGroups(visibleLogicFindings)
        ) : (
          <div className={FINDING_EMPTY_CLASS}>
            <strong className={EMPTY_STATE_TITLE_CLASS}>{visibleLogicCheckStatus === 'success' ? '暂未发现逻辑谬误' : hasStaleLogicCheckResult ? '投标文件已变化' : '等待逻辑谬误检查'}</strong>
            <p className={EMPTY_STATE_TEXT_CLASS}>{logicCheckSummaryText}</p>
          </div>
        )}
      </>
    );
  }

  const toolbarGroups: WorkflowActionGroup[] = [
    ...(step === 'results' ? [{
      id: 'rejection-check-export',
      actions: [{
        id: 'export-excel',
        label: exportingExcel ? '导出中...' : '导出 Excel',
        icon: <ToolbarDocumentIcon />,
        variant: 'success' as const,
        disabled: checkRunning || exportingExcel || !hasExportableCurrentResult,
        tooltip: checkRunning
          ? '请等待当前检查结束后再导出'
          : !hasExportableCurrentResult
            ? '没有当前检查输入对应的可导出结果'
            : '导出当前废标项、错别字和逻辑问题',
        onClick: () => { void exportCheckResultsExcel(); },
      }],
    }] : []),
    {
      id: 'rejection-check-reset',
      actions: [
        {
          id: 'reset',
          label: '重置',
          variant: 'danger',
          disabled: (!hasAnyWorkspaceData && step === 'documents') || busy !== null || extractionRunning || checkRunning,
          tooltip: '清空当前废标项检查文件',
          onClick: resetWorkspace,
        },
        {
          id: 'home',
          label: '首页',
          variant: step === 'documents' ? 'primary' : 'secondary',
          tooltip: '回到选择标书',
          onClick: () => switchStep('documents'),
        },
      ],
    },
    {
      id: 'rejection-check-navigation',
      actions: [
        {
          id: 'previous-step',
          label: '上一步',
          icon: <ToolbarArrowLeftIcon />,
          disabled: activeIndex <= 0 || extractionRunning || checkRunning,
          tooltip: activeIndex <= 0 ? '当前已经是第一步' : `返回${stepLabels[steps[activeIndex - 1]]}`,
          onClick: () => goToOffset(-1),
        },
        {
          id: 'next-step',
          label: '下一步',
          icon: <ToolbarArrowRightIcon />,
          variant: 'primary',
          disabled: activeIndex >= steps.length - 1 || (step === 'documents' && !canGoNext) || extractionRunning || checkRunning,
          tooltip: activeIndex >= steps.length - 1
            ? '当前已经是最后一步'
            : step === 'documents' && !canGoNext
              ? '请先准备招标文件和投标文件'
              : `进入${stepLabels[steps[activeIndex + 1]]}`,
          onClick: () => goToOffset(1),
        },
      ],
    },
  ];

  return (
    <div className={cn(pageShell, 'relative h-full w-full min-h-0 flex-1 overflow-hidden max-[860px]:overflow-auto')}>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-4 py-2.5 text-xs tabular-nums text-ink-secondary">
        <span className="font-medium text-ink">风险概览</span>
        <Badge tone="danger">废标风险 {visibleRejectionFindings.length}</Badge>
        <Badge tone="warning">错别字 {visibleTypoFindings.length}</Badge>
        <Badge tone="info">逻辑问题 {visibleLogicFindings.length}</Badge>
        <span className="ml-auto">{tenderDocuments.length} 份招标文件 · {bidDocuments.length} 份投标文件</span>
      </div>
      {step === 'documents' ? (
        <>
          <PageHeader title="废标项检查 · 选择标书" subtitle="导入招标文件与投标文件，自动识别废标条款、错别字与逻辑问题。" />
          <Card className="grid gap-3.5 px-6 pb-[22px] pt-5">

            <div className="grid gap-3">
              <article className="grid min-h-[86px] grid-cols-[168px_minmax(180px,1fr)_auto] items-center gap-4 rounded-lg border border-line bg-surface py-3.5 pl-[22px] pr-[18px] max-[860px]:grid-cols-1 max-[860px]:items-stretch">
                <div className="grid gap-[5px]">
                  <span className="w-max rounded-full bg-brand-subtle px-2 py-1 text-xs font-extrabold text-brand">01</span>
                  <strong className="text-[19px] text-ink">招标文件</strong>
                </div>
                <div className="min-w-0">
                  {tenderDocuments.length ? (
                    <div className="grid max-h-[260px] gap-2.5 overflow-auto pr-1">
                      {tenderDocuments.map((document, index) => (
                        <div className="grid gap-1.5" key={document.id}>
                          <span className="w-max rounded-full bg-brand-subtle px-2 py-[3px] text-xs font-black text-brand">{`招标文件${index + 1}`}</span>
                          <DocumentFilePill document={document} />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="grid min-h-[58px] content-center gap-1 rounded-lg border border-brand-subtle bg-surface px-3.5 py-2.5">
                      <strong className="text-sm text-ink">等待招标文件</strong>
                      <span className="text-[13px] text-ink-secondary">用于识别废标条款、响应格式和强制性要求。</span>
                    </div>
                  )}
                </div>
                <div className="flex min-w-[230px] flex-wrap justify-end gap-2.5 max-[860px]:min-w-0 max-[860px]:justify-start">
                  <Button variant="secondary" size="lg" className="min-w-24" onClick={readTenderFromTechnicalPlan} disabled={busy !== null}>
                    {busy === 'technical-plan' ? '读取中...' : '从技术方案读取'}
                  </Button>
                  <Button size="lg" className="min-w-24" onClick={() => void importParsedDocument('tender')} disabled={busy !== null}>
                    {busy === 'tender-upload' ? '解析中...' : tenderDocuments.length ? '替换' : '上传'}
                  </Button>
                </div>
              </article>

              <article className="grid min-h-[86px] grid-cols-[168px_minmax(180px,1fr)_auto] items-center gap-4 rounded-lg border border-line bg-surface py-3.5 pl-[22px] pr-[18px] max-[860px]:grid-cols-1 max-[860px]:items-stretch">
                <div className="grid gap-[5px]">
                  <span className="w-max rounded-full bg-brand-subtle px-2 py-1 text-xs font-extrabold text-brand">02</span>
                  <strong className="text-[19px] text-ink">投标文件</strong>
                  <small className="text-xs text-ink-secondary">必选，可多份</small>
                </div>
                <div className="min-w-0">
                  {bidDocuments.length ? (
                    <div className="grid max-h-[260px] gap-2.5 overflow-auto pr-1">
                      {bidDocuments.map((document, index) => (
                        <div className="grid gap-1.5" key={document.id}>
                          <span className="w-max rounded-full bg-brand-subtle px-2 py-[3px] text-xs font-black text-brand">{`投标文件${index + 1}`}</span>
                          <DocumentFilePill document={document} onRemove={() => removeDocument('bid', document.id)} />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="grid min-h-[58px] content-center gap-1 rounded-lg border border-brand-subtle bg-surface px-3.5 py-2.5">
                      <strong className="text-sm text-ink">等待投标文件</strong>
                      <span className="text-[13px] text-ink-secondary">可一次选择多份，也可以后续继续追加上传。</span>
                    </div>
                  )}
                </div>
                <div className="flex min-w-[104px] flex-wrap justify-end gap-2.5 max-[860px]:min-w-0 max-[860px]:justify-start">
                  <Button size="lg" className="min-w-24" onClick={() => void importParsedDocument('bid')} disabled={busy !== null}>
                    {busy === 'bid-upload' ? '解析中...' : bidDocuments.length ? '继续上传' : '上传'}
                  </Button>
                </div>
              </article>
            </div>
          </Card>

          <div className={DOCUMENT_TABS_CLASS} role="tablist" aria-label="废标项检查正文切换">
            {[
              ...(tenderDocuments.length > 1 ? [{ id: 'tender', label: '招标文件全文' }] : []),
              ...(tenderDocuments.length > 1 ? tenderDocuments.map((document, index) => ({ id: document.id, label: `招标文件${index + 1}` })) : [{ id: 'tender', label: '招标文件' }]),
              ...bidDocuments.map((document, index) => ({ id: document.id, label: `投标文件${index + 1}` })),
            ].map((tab) => {
              const isActive = tab.id === activeDocumentTab;
              return (
                <button
                  type="button"
                  className={cn(DOCUMENT_TAB_BASE_CLASS, isActive && DOCUMENT_TAB_ACTIVE_CLASS)}
                  role="tab"
                  aria-selected={isActive}
                  aria-controls={`rejection-document-panel-${tab.id}`}
                  id={`document-switch-tab-${tab.id}`}
                  key={tab.id}
                  onClick={() => setActiveDocumentTab(tab.id)}
                >
                  <strong className={DOCUMENT_TAB_LABEL_CLASS}>{tab.label}</strong>
                </button>
              );
            })}
          </div>

          <Card
            className={READER_CARD_CLASS}
            role="tabpanel"
            id={`rejection-document-panel-${activeDocumentTab}`}
            aria-labelledby={`document-switch-tab-${activeDocumentTab}`}
          >
            <div className={READER_HEAD_CLASS}>
              <strong className={READER_HEAD_TITLE_CLASS}>{activeDocumentTab === 'tender' ? '招标文件正文' : activeTenderSourceDocument ? `${getTenderDocumentLabel(tenderDocuments, activeDocumentTab)}正文` : `${getBidDocumentLabel(bidDocuments, activeDocumentTab)}正文`}</strong>
              <span className={READER_HEAD_META_CLASS}>{activeDocument ? `${activeDocument.fileName} · ${sourceLabels[activeDocument.source]}` : '等待上传'}</span>
            </div>

            {activeDocument ? (
              <MarkdownFullscreenViewer className="markdown-viewer min-h-0" title={`${activeDocument.fileName}全屏查看`}>
                <MarkdownRenderer>
                  {activeDocument.content}
                </MarkdownRenderer>
              </MarkdownFullscreenViewer>
            ) : (
              <div className={READER_EMPTY_CLASS}>
                <strong className={EMPTY_STATE_TITLE_CLASS}>尚未准备{activeDocumentTab === 'tender' ? '招标文件' : '投标文件'}</strong>
                <p className={EMPTY_STATE_TEXT_CLASS}>{activeDocumentTab === 'tender' || activeTenderSourceDocument ? '可从技术方案读取招标文件，也可以直接上传并解析成 Markdown。' : '请上传至少一份投标文件，页面会在这里展示解析后的 Markdown 正文。'}</p>
              </div>
            )}
          </Card>
        </>
      ) : step === 'items' ? (
        <>
          <Card className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-[18px] px-6 py-[22px] max-[1100px]:grid-cols-1 max-[1100px]:items-stretch">
            <div>
              <span className={SECTION_KICKER_CLASS}>STEP 02</span>
              <strong className="mb-[5px] mt-[7px] block text-2xl tracking-[-0.025em] text-ink">无效与废标项</strong>
              <p className="m-0 text-ink-secondary">先提取招标文件中的无效投标和废标项，再补充自定义检查项。</p>
            </div>
            <div className={cn(RESULT_STATUS_CLASS, RESULT_STATUS_TONE_CLASS[visibleExtractionStatus])}>
              <span className={RESULT_STATUS_TITLE_CLASS}>{extractionStatusLabels[visibleExtractionStatus]}</span>
              <small className={RESULT_STATUS_DESC_CLASS}>{resultSourceLabel}</small>
            </div>
            <Button
              size="lg"
              onClick={() => void prepareInvalidBidAndRejectionItems(Boolean(visibleExtractionContent.trim()) || visibleExtractionStatus === 'error')}
              disabled={!tenderDocument || extractionRunning}
            >
              {extractionRunning ? '解析中...' : visibleExtractionContent.trim() ? '重新解析' : '开始解析'}
            </Button>
          </Card>

          <div className={DOCUMENT_TABS_CLASS} role="tablist" aria-label="无效与废标项内容切换">
            {resultTabs.map((tab) => {
              const isActive = tab.id === activeResultTab;
              return (
                <button
                  type="button"
                  className={cn(DOCUMENT_TAB_BASE_CLASS, isActive && DOCUMENT_TAB_ACTIVE_CLASS)}
                  role="tab"
                  aria-selected={isActive}
                  aria-controls={`rejection-result-panel-${tab.id}`}
                  id={`rejection-result-tab-${tab.id}`}
                  key={tab.id}
                  onClick={() => setActiveResultTab(tab.id)}
                >
                  <strong className={DOCUMENT_TAB_LABEL_CLASS}>{tab.label}</strong>
                </button>
              );
            })}
          </div>

          <Card
            className={READER_CARD_CLASS}
            role="tabpanel"
            id={`rejection-result-panel-${activeResultTab}`}
            aria-labelledby={`rejection-result-tab-${activeResultTab}`}
          >
            <div className={READER_HEAD_CLASS}>
              <strong className={READER_HEAD_TITLE_CLASS}>{activeResultTab === 'analysis' ? '解析结果' : '自定义检查项'}</strong>
              <span className={READER_HEAD_META_CLASS}>{activeResultTab === 'analysis' ? `${extractionStatusLabels[visibleExtractionStatus]} · ${resultSourceLabel}` : customCheckItemsDisabled ? '任务运行中暂不能修改自定义检查项，当前检查会使用启动任务时的内容' : '可填写补充检查口径、人工关注项或项目经验'}</span>
            </div>

            {activeResultTab === 'analysis' ? (
              visibleExtractionContent.trim() ? (
                <MarkdownFullscreenViewer className="markdown-viewer min-h-0" title="解析结果全屏查看">
                  <MarkdownRenderer>
                    {visibleExtractionContent}
                  </MarkdownRenderer>
                </MarkdownFullscreenViewer>
              ) : (
                <div className={READER_EMPTY_CLASS}>
                  <strong className={EMPTY_STATE_TITLE_CLASS}>{visibleExtractionStatus === 'error' ? invalidBidAndRejectionItems.error || '解析失败' : '等待解析无效与废标项'}</strong>
                  <p className={EMPTY_STATE_TEXT_CLASS}>{extractionRunning ? '正在提取招标文件中的无效投标、废标项和可能风险。' : '进入本步骤后会自动解析；也可以点击上方“开始解析”。'}</p>
                </div>
              )
            ) : (
              <MarkdownEditor
                className="h-full min-h-0"
                value={customCheckItems}
                onChange={setCustomCheckItems}
                disabled={customCheckItemsDisabled}
                placeholder="输入自定义检查项，例如：\n- 关注报价文件是否存在多处不一致\n- 关注资格证明材料有效期是否覆盖投标截止时间\n- 关注技术偏离表是否遗漏关键参数响应"
              />
            )}
          </Card>
        </>
      ) : (
        <>
          <Card className="grid h-full min-h-0 grid-rows-[auto_auto_minmax(0,1fr)] gap-[18px] p-6 max-[860px]:h-auto max-[860px]:min-h-[620px] max-[860px]:p-[18px]">
            <div className="flex min-h-[58px] items-center justify-between gap-[18px] max-[860px]:flex-col max-[860px]:items-stretch">
              <div>
                <span className={SECTION_KICKER_CLASS}>STEP 03</span>
                <h2 className="m-0 mt-2 text-[28px] font-bold tracking-[-0.035em] text-ink">检查结果</h2>
              </div>
              <div className="flex items-center gap-2.5 max-[860px]:flex-col max-[860px]:items-stretch">
                <button
                  type="button"
                  className="grid h-[42px] w-[42px] place-items-center rounded-lg border border-brand-subtle bg-brand-subtle text-brand hover:border-brand/30 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-5 [&_svg]:w-5 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.8] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
                  onClick={openCheckConfigDialog}
                  aria-label="打开检查配置"
                  title="检查配置"
                >
                  <SettingsIcon aria-hidden="true" />
                </button>
                <Button
                  size="lg"
                  onClick={openCheckConfigDialog}
                  disabled={checkRunning || extractionRunning}
                >
                  {checkActionLabel}
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-3 overflow-hidden rounded-lg border border-line bg-surface max-[860px]:grid-cols-1" role="tablist" aria-label="废标项检查结果类型">
              {checkResultTabs.map((tab, index) => {
                const isActive = tab.id === activeCheckResultTab;
                const enabled = isCheckResultTabEnabled(tab.id, checkOptions);
                const status: RejectionCheckTabStatus = !enabled
                  ? 'disabled'
                  : tab.id === 'rejection'
                    ? visibleRejectionCheckStatus
                    : tab.id === 'typo'
                      ? visibleTypoCheckStatus
                      : visibleLogicCheckStatus;
                const progressMessage = tab.id === 'rejection'
                  ? rejectionCheckResult.progressMessage
                  : tab.id === 'typo'
                    ? typoCheckResult.progressMessage
                    : logicCheckResult.progressMessage;
                const progress = getCheckResultTabProgress(status, progressMessage);
                return (
                  <button
                    type="button"
                    className={cn(
                      CHECK_TAB_BASE_CLASS,
                      isActive ? 'bg-surface' : 'bg-transparent hover:bg-brand-subtle',
                      index < checkResultTabs.length - 1 && 'max-[860px]:border-b max-[860px]:border-line',
                    )}
                    role="tab"
                    aria-selected={isActive}
                    aria-controls={`rejection-check-result-panel-${tab.id}`}
                    id={`rejection-check-result-tab-${tab.id}`}
                    key={tab.id}
                    onClick={() => setActiveCheckResultTab(tab.id)}
                  >
                    <span className="flex items-center justify-between gap-3">
                      <strong className="text-xl text-ink">{tab.label}</strong>
                      <em className={cn('rounded-full px-[9px] py-[5px] text-xs font-extrabold not-italic', CHECK_TAB_TONE_CLASS[status])}>{checkTabStatusLabels[status]}</em>
                    </span>
                    <span className="block h-2 overflow-hidden rounded-full bg-brand-subtle" aria-label={`${tab.label}检查进度 ${progress}%`}>
                      <span className="block h-full rounded-full bg-surface" style={{ width: `${progress}%` }} />
                    </span>
                  </button>
                );
              })}
            </div>

            <div
              className={cn(
                'flex min-h-0 flex-col overflow-auto rounded-lg border border-line bg-surface',
                isCheckResultTabEnabled(activeCheckResult.id, checkOptions)
                  ? 'justify-start gap-[18px] p-6 max-[860px]:p-[18px]'
                  : 'justify-center p-[34px]',
              )}
              role="tabpanel"
              id={`rejection-check-result-panel-${activeCheckResult.id}`}
              aria-labelledby={`rejection-check-result-tab-${activeCheckResult.id}`}
            >
              {activeCheckResult.id === 'rejection' ? (
                <>
                  <div className={CHECK_SUMMARY_CLASS}>
                    <div>
                      <span className={SECTION_KICKER_CLASS}>废标项检查</span>
                      <h3 className={CHECK_SUMMARY_TITLE_CLASS}>{visibleRejectionCheckStatus === 'running' ? '正在检查投标文件' : '废标项检查结果'}</h3>
                      <p className={CHECK_SUMMARY_TEXT_CLASS}>{rejectionCheckSummaryText}</p>
                    </div>
                    <div className={cn(RESULT_STATUS_CLASS, RESULT_STATUS_TONE_CLASS[visibleRejectionCheckStatus])}>
                      <span className={RESULT_STATUS_TITLE_CLASS}>{checkRunStatusLabels[visibleRejectionCheckStatus]}</span>
                      <small className={RESULT_STATUS_DESC_CLASS}>{visibleRejectionCheckStatus === 'success' ? `${visibleRejectionFindings.length} 个风险项` : rejectionCheckResult.progressMessage || '等待执行'}</small>
                    </div>
                  </div>
                  {renderBidResultFilter(visibleRejectionFindings)}

                  {visibleRejectionCheckStatus === 'running' ? (
                    <div className={FINDING_EMPTY_CLASS}>
                      <strong className={EMPTY_STATE_TITLE_CLASS}>AI 正在执行三轮检查</strong>
                      <p className={EMPTY_STATE_TEXT_CLASS}>{rejectionCheckResult.progressMessage || '正在分析检查范围、逐项核查投标文件并补充定稿。'}</p>
                    </div>
                  ) : visibleRejectionCheckStatus === 'error' ? (
                    <div className={FINDING_EMPTY_CLASS}>
                      <strong className={EMPTY_STATE_TITLE_CLASS}>{rejectionCheckResult.error || '废标项检查失败'}</strong>
                      <p className={EMPTY_STATE_TEXT_CLASS}>请确认模型配置可用，或重新检查当前投标文件。</p>
                      <Button variant="secondary" size="lg" onClick={() => retrySingleCheck('rejection')} disabled={checkRunning || extractionRunning || !bidDocuments.length || visibleExtractionStatus !== 'success' || !currentRejectionCheckInputSignature}>
                        重新检查废标项
                      </Button>
                    </div>
                  ) : filterFindingsByActiveBid(visibleRejectionFindings).length ? (
                    renderRejectionFindingGroups(visibleRejectionFindings)
                  ) : (
                    <div className={FINDING_EMPTY_CLASS}>
                      <strong className={EMPTY_STATE_TITLE_CLASS}>{visibleRejectionCheckStatus === 'success' ? '暂未发现废标项风险' : hasStaleRejectionCheckResult ? '检查输入已变化' : '等待废标项检查'}</strong>
                      <p className={EMPTY_STATE_TEXT_CLASS}>{rejectionCheckSummaryText}</p>
                    </div>
                  )}
                </>
              ) : activeCheckResult.id === 'typo' ? renderTypoCheckContent() : renderLogicCheckContent()}
            </div>
          </Card>

          <Dialog.Root open={checkConfigDialogOpen} onOpenChange={setCheckConfigDialogOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
              <Dialog.Content className={CHECK_CONFIG_CARD_CLASS}>
                <div className="grid flex-none gap-2">
                  <span className={SECTION_KICKER_CLASS}>检查配置</span>
                  <Dialog.Title className="m-0 text-[22px] font-bold tracking-[-0.02em] text-ink">检查结果配置</Dialog.Title>
                </div>

                <div className={CHECK_CONFIG_LIST_CLASS}>
                  <label className={CHECK_CONFIG_ROW_CLASS}>
                    <span>
                      <strong>废标项检查</strong>
                      <small>基于招标文件无效与废标项检查投标文件响应风险，默认必选。</small>
                    </span>
                    <Switch.Root className={CHECK_CONFIG_SWITCH_CLASS} checked disabled aria-label="废标项检查">
                      <Switch.Thumb className={CHECK_CONFIG_SWITCH_THUMB_CLASS} />
                    </Switch.Root>
                  </label>
                  <label className={CHECK_CONFIG_ROW_CLASS}>
                    <span>
                      <strong>错别字检查</strong>
                      <small>检查投标文件中的错别字、明显别字和文字疏漏。</small>
                    </span>
                    <Switch.Root
                      className={CHECK_CONFIG_SWITCH_CLASS}
                      checked={draftCheckOptions.typoCheck}
                      onCheckedChange={(checked) => setDraftCheckOptions((prev) => ({ ...prev, typoCheck: checked }))}
                      aria-label="错别字检查"
                    >
                      <Switch.Thumb className={CHECK_CONFIG_SWITCH_THUMB_CLASS} />
                    </Switch.Root>
                  </label>
                  <label className={CHECK_CONFIG_ROW_CLASS}>
                    <span>
                      <strong>逻辑谬误检查</strong>
                      <small>检查前后矛盾、逻辑不一致和表述漏洞。</small>
                    </span>
                    <Switch.Root
                      className={CHECK_CONFIG_SWITCH_CLASS}
                      checked={draftCheckOptions.logicCheck}
                      onCheckedChange={(checked) => setDraftCheckOptions((prev) => ({ ...prev, logicCheck: checked }))}
                      aria-label="逻辑谬误检查"
                    >
                      <Switch.Thumb className={CHECK_CONFIG_SWITCH_THUMB_CLASS} />
                    </Switch.Root>
                  </label>
                </div>

                <div className={CHECK_CONFIG_ACTIONS_CLASS}>
                  <Dialog.Close asChild>
                    <Button variant="secondary" size="lg">取消</Button>
                  </Dialog.Close>
                  <Button variant="secondary" size="lg" onClick={saveCheckOptions}>
                    保存配置
                  </Button>
                  <Button size="lg" onClick={startCheckWithOptions} disabled={checkRunning || extractionRunning || !bidDocuments.length || (draftCheckOptions.rejectionCheck && (visibleExtractionStatus !== 'success' || !currentRejectionCheckInputSignature))}>
                    {checkActionLabel}
                  </Button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </>
      )}

      <WorkflowActionBar groups={toolbarGroups} label="废标项检查工具条" />
    </div>
  );
}

export default RejectionCheckPage;
