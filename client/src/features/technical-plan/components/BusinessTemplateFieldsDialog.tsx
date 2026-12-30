// 商务模板字段填写对话框（Web 简化版）：
// 展示 apply-template-fields 生成的最终字段清单，按模板原句手工填写文字 / 勾选 / 择一 / 附件路径，
// 保存后由服务端 fill-template-fields 回填生成 template-filled.docx，整本导出自动使用。
import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAutoConfirmation, useAutoConfirmationCountdown } from '../../../shared/ui';
import { Button, Input, Select } from '../../../shared/ui/primitives';
import type {
  BidTemplateAssetImage,
  BidTemplateAutoFillSuggestion,
  BidTemplateAutoFillSummary,
  BidTemplateAttachment,
  BidTemplateEvidenceBinding,
  BidTemplateFieldDefinition,
  BidTemplateLayout,
  BidTemplateLayoutCheckReport,
  BidTemplateRuleTableFill,
} from '../../../shared/api/technical-plan';
import type { BackgroundTaskState } from '../types';
import BusinessTemplateAttachmentField from './BusinessTemplateAttachmentField';
import BusinessTemplateLayoutPreview from './BusinessTemplateLayoutPreview';
import BusinessTemplateRuleTables, { buildRuleTableFills, collectRuleTables, extractRuleTableDraftValues } from './BusinessTemplateRuleTables';
import BusinessTemplateTableSlots, {
  buildTableSlotFills,
  createTableSlotDrafts,
  type TableSlotDraft,
} from './BusinessTemplateTableSlots';
import { findTotalAmountLink } from './amountLinkage';
import { toChineseAmount } from '../services/amountUppercase';

interface BusinessTemplateFieldsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fields: BidTemplateFieldDefinition[];
  values?: Record<string, unknown> | null;
  ruleTables?: BidTemplateRuleTableFill[] | null;
  hasFilled?: boolean;
  saving?: boolean;
  onSave: (values: Array<Record<string, unknown>>, ruleTables?: BidTemplateRuleTableFill[]) => Promise<void> | void;
  onGenerateRuleTables?: () => Promise<void> | void;
  onAutoFill?: () => Promise<void> | void;
  ruleTablesTask?: BackgroundTaskState;
  autoFillTask?: BackgroundTaskState;
  onCancelTask?: (type: string, reason: string) => Promise<void> | void;
}

interface FieldDraft {
  text: string;
  selected: string[];
  option: string;
  image: string;
  /** 选填留空：清空占位与底色但保留内容控件（fill-template-fields 的 blank）。 */
  blank: boolean;
}

type FieldKind = 'text' | 'choice' | 'select' | 'attachment' | 'table';

const AUTO_FILL_EVIDENCE_LABELS: Record<string, string> = {
  project: '项目信息',
  'tender-analysis': '招标解析结果',
  'global-facts': '全局事实',
  'credential-library': '资信库事实',
  'tender-file': '招标文件原文',
  'existing-values': '已填字段',
  'field-options': '字段可选项',
  'linked-field': '联动字段',
};

function isDraftEmpty(draft: FieldDraft | undefined): boolean {
  if (!draft) return true;
  if (draft.blank) return false;
  return !draft.text.trim() && !draft.selected.length && !draft.option.trim() && !draft.image.trim();
}

function resolveFieldKind(field: BidTemplateFieldDefinition): FieldKind {
  const kind = String(field.kind || 'text');
  if (kind === 'choice' || kind === 'select' || kind === 'attachment' || kind === 'table') return kind;
  return 'text';
}

function createDraft(field: BidTemplateFieldDefinition, values?: Record<string, unknown> | null): FieldDraft {
  const saved = values?.[field.id] as { value?: unknown; selected?: unknown; option?: unknown; image?: unknown; blank?: unknown } | undefined;
  return {
    text: typeof saved?.value === 'string' ? saved.value : '',
    selected: Array.isArray(saved?.selected) ? saved.selected.map((entry) => String(entry)) : [],
    option: typeof saved?.option === 'string' ? saved.option : '',
    image: typeof saved?.image === 'string' ? saved.image : '',
    blank: saved?.blank === true,
  };
}

export default function BusinessTemplateFieldsDialog({
  open,
  onOpenChange,
  fields,
  values,
  ruleTables: savedRuleTables,
  hasFilled,
  saving,
  onSave,
  onGenerateRuleTables,
  onAutoFill,
  ruleTablesTask,
  autoFillTask,
  onCancelTask,
}: BusinessTemplateFieldsDialogProps) {
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>({});
  const [slotDrafts, setSlotDrafts] = useState<Record<string, TableSlotDraft>>({});
  const [autoConfirmationSuppressed, setAutoConfirmationSuppressed] = useState(false);
  const { enabled: autoConfirmationEnabled, setEnabled: setAutoConfirmationEnabled } = useAutoConfirmation();
  const [keyword, setKeyword] = useState('');
  const [view, setView] = useState<'form' | 'preview' | 'check'>('form');
  const [layout, setLayout] = useState<BidTemplateLayout | null>(null);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [layoutError, setLayoutError] = useState('');
  const [layoutCheck, setLayoutCheck] = useState<BidTemplateLayoutCheckReport | null>(null);
  const [layoutCheckLoading, setLayoutCheckLoading] = useState(false);
  const [layoutCheckError, setLayoutCheckError] = useState('');
  const [assetImages, setAssetImages] = useState<BidTemplateAssetImage[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assetsError, setAssetsError] = useState('');
  const [attachments, setAttachments] = useState<BidTemplateAttachment[]>([]);
  const [evidenceBindings, setEvidenceBindings] = useState<Record<string, BidTemplateEvidenceBinding>>({});
  const [credentialFactsSections, setCredentialFactsSections] = useState<string[]>([]);
  const [generatingRuleTables, setGeneratingRuleTables] = useState(false);
  const [autoFillSuggestions, setAutoFillSuggestions] = useState<Record<string, BidTemplateAutoFillSuggestion>>({});
  const [autoFillSummary, setAutoFillSummary] = useState<BidTemplateAutoFillSummary | null>(null);
  const [onlyUnfilledOrReview, setOnlyUnfilledOrReview] = useState(false);
  const [cancellingTaskType, setCancellingTaskType] = useState('');
  const appliedAutoFillTaskRef = useRef('');
  const totalAmountLink = useMemo(() => findTotalAmountLink(fields), [fields]);
  const ruleTablesRunning = ruleTablesTask?.status === 'running';
  const autoFillRunning = autoFillTask?.status === 'running';
  const ruleTablesBusy = generatingRuleTables || ruleTablesRunning;

  useEffect(() => {
    if (open) {
      setAutoConfirmationSuppressed(false);
    } else {
      appliedAutoFillTaskRef.current = '';
      setOnlyUnfilledOrReview(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const next = Object.fromEntries(fields.map((field) => [field.id, createDraft(field, values)])) as Record<string, FieldDraft>;
    if (totalAmountLink) {
      const sourceText = (next[totalAmountLink.sourceId]?.text || '').trim();
      const target = next[totalAmountLink.targetId];
      if (target && !target.text.trim() && sourceText) {
        target.text = toChineseAmount(sourceText) || '';
      }
    }
    setDrafts(next);
    setKeyword('');
  }, [open, fields, values, totalAmountLink]);

  useEffect(() => {
    if (autoFillTask?.status !== 'running') return;
    setAutoFillSuggestions({});
    setAutoFillSummary(null);
  }, [autoFillTask?.status, autoFillTask?.task_id]);

  // P0-3：任务完成后将统计中的逐项建议恢复为草稿；只填充空白字段，不覆盖人工输入。
  useEffect(() => {
    if (!open || autoFillTask?.status !== 'success' || !autoFillTask.task_id) return;
    if (appliedAutoFillTaskRef.current === autoFillTask.task_id) return;
    appliedAutoFillTaskRef.current = autoFillTask.task_id;
    const stats = autoFillTask.stats as {
      suggestions?: BidTemplateAutoFillSuggestion[];
      summary?: BidTemplateAutoFillSummary;
    } | undefined;
    const suggestions = Array.isArray(stats?.suggestions) ? stats.suggestions : [];
    const metadata: Record<string, BidTemplateAutoFillSuggestion> = {};
    for (const suggestion of suggestions) metadata[suggestion.id] = suggestion;
    setAutoFillSuggestions(metadata);
    setAutoFillSummary(stats?.summary || null);
    if (!suggestions.length) return;
    setDrafts((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const suggestion of suggestions) {
        const fill = suggestion.fill;
        if (!fill) continue;
        const current = next[suggestion.id] || { text: '', selected: [], option: '', image: '', blank: false };
        if (!isDraftEmpty(current)) continue;
        if (fill.blank) {
          next[suggestion.id] = { ...current, text: '', selected: [], option: '', image: '', blank: true };
          changed = true;
        } else if (suggestion.kind === 'choice' && Array.isArray(fill.selected) && fill.selected.length) {
          next[suggestion.id] = { ...current, blank: false, selected: fill.selected.map((entry) => String(entry)) };
          changed = true;
        } else if (suggestion.kind === 'select' && typeof fill.option === 'string' && fill.option.trim()) {
          next[suggestion.id] = { ...current, blank: false, option: fill.option.trim() };
          changed = true;
        } else if (typeof fill.value === 'string' && fill.value.trim()) {
          next[suggestion.id] = { ...current, blank: false, text: fill.value };
          changed = true;
        }
      }
      return changed ? next : previous;
    });
    setAutoConfirmationSuppressed(true);
  }, [open, autoFillTask]);

  // 打开对话框时读取最终商务模板版式；失败不影响表单填写。
  useEffect(() => {
    if (!open) {
      setView('form');
      return;
    }
    setView('form');
    setLayout(null);
    setLayoutError('');
    setLayoutCheck(null);
    setLayoutCheckError('');
    setLayoutCheckLoading(false);
    const api = window.yibiao?.technicalPlan;
    if (!api?.getBidTemplateLayout) {
      setLayoutError('当前环境不支持读取商务模板版式。');
      return;
    }
    let cancelled = false;
    setLayoutLoading(true);
    api.getBidTemplateLayout()
      .then((result) => {
        if (cancelled) return;
        setLayout(result?.layout || null);
      })
      .catch((error) => {
        if (cancelled) return;
        setLayoutError(error instanceof Error ? error.message : '读取商务模板版式失败');
      })
      .finally(() => {
        if (!cancelled) setLayoutLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, fields]);

  // 打开对话框时读取资信库图片列表，供附件字段选图；失败不影响手动上传。
  useEffect(() => {
    if (!open) return;
    setAssetImages([]);
    setAssetsError('');
    setAttachments([]);
    setEvidenceBindings({});
    setCredentialFactsSections([]);
    const api = window.yibiao?.technicalPlan;
    if (!api?.getBidTemplateAssetImages) {
      setAssetsError('当前环境不支持读取资信库图片。');
      return;
    }
    let cancelled = false;
    setAssetsLoading(true);
    api.getBidTemplateAssetImages()
      .then((result) => {
        if (cancelled) return;
        setAssetImages(result?.images || []);
      })
      .catch((error) => {
        if (cancelled) return;
        setAssetsError(error instanceof Error ? error.message : '读取资信库图片失败');
      })
      .finally(() => {
        if (!cancelled) setAssetsLoading(false);
      });
    api.getBidTemplateAttachments?.()
      .then((result) => {
        if (!cancelled) setAttachments(Array.isArray(result?.attachments) ? result.attachments : []);
      })
      .catch(() => undefined);
    api.getBidTemplateEvidence?.()
      .then((result) => {
        if (cancelled) return;
        const map: Record<string, BidTemplateEvidenceBinding> = {};
        for (const binding of result?.bindings || []) map[binding.fieldId] = binding;
        setEvidenceBindings(map);
        setCredentialFactsSections(Array.isArray(result?.credentialFactsSections) ? result.credentialFactsSections : []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, fields]);

  const ruleTables = useMemo(() => collectRuleTables(layout, fields), [layout, fields]);
  const ruleTableFieldIds = useMemo(() => new Set(ruleTables.flatMap((table) => table.fieldIds)), [ruleTables]);
  const tableSlotFields = useMemo(() => fields.filter((field) => resolveFieldKind(field) === 'table'), [fields]);
  const editableFields = useMemo(
    () => fields.filter((field) => resolveFieldKind(field) !== 'table' && !ruleTableFieldIds.has(field.id)),
    [fields, ruleTableFieldIds],
  );

  // table-slot 是整张新建表，不依赖 layout 中的原表；按已保存 rule_tables 恢复手工草稿。
  useEffect(() => {
    if (!open) return;
    setSlotDrafts(createTableSlotDrafts(tableSlotFields, savedRuleTables || []));
  }, [open, fields, savedRuleTables, tableSlotFields]);

  // 已保存的规则表（AI 或手工）回显到模板原表行草稿；仅填充空值，不覆盖用户正在编辑的内容。
  useEffect(() => {
    if (!open || !savedRuleTables?.length || !ruleTables.length) return;
    const saved = extractRuleTableDraftValues(ruleTables, savedRuleTables);
    const entries = Object.entries(saved);
    if (!entries.length) return;
    setDrafts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [id, text] of entries) {
        if (!text) continue;
        const draft = next[id] || { text: '', selected: [], option: '', image: '', blank: false };
        if (!draft.text.trim()) {
          next[id] = { ...draft, text };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [open, savedRuleTables, ruleTables]);

  const filteredFields = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return editableFields.filter((field) => {
      if (onlyUnfilledOrReview) {
        const needsReview = Boolean(autoFillSuggestions[field.id]?.needsReview);
        if (!isDraftEmpty(drafts[field.id]) && !needsReview) return false;
      }
      if (!kw) return true;
      return `${field.name} ${field.section || ''} ${field.subject || ''} ${field.context || ''}`.toLowerCase().includes(kw);
    });
  }, [autoFillSuggestions, drafts, editableFields, keyword, onlyUnfilledOrReview]);

  const autoFillNeedsReviewCount = useMemo(
    () => Object.values(autoFillSuggestions).filter((suggestion) => suggestion.needsReview).length,
    [autoFillSuggestions],
  );

  const groups = useMemo(() => {
    const map = new Map<string, BidTemplateFieldDefinition[]>();
    for (const field of filteredFields) {
      const key = (field.section || field.subject || '未分章节').trim() || '未分章节';
      const list = map.get(key) || [];
      list.push(field);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [filteredFields]);

  const buildValues = () => {
    const list: Array<Record<string, unknown>> = [];
    for (const field of editableFields) {
      const kind = resolveFieldKind(field);
      const draft = drafts[field.id];
      if (!draft) continue;
      if (draft.blank) {
        list.push({ id: field.id, blank: true });
      } else if (kind === 'choice') {
        if (draft.selected.length) list.push({ id: field.id, selected: draft.selected });
      } else if (kind === 'select') {
        if (draft.option.trim()) list.push({ id: field.id, option: draft.option.trim() });
      } else if (kind === 'attachment') {
        if (draft.image.trim()) list.push({ id: field.id, image: draft.image.trim() });
      } else if (draft.text.trim()) {
        list.push({ id: field.id, value: draft.text.trim() });
      }
    }
    return list;
  };

  const filledRuleCellCount = useMemo(
    () => buildRuleTableFills(ruleTables, drafts).reduce((sum, table) => sum + (table.rows || []).reduce((rowSum, row) => rowSum + (row.cells?.length || 0), 0), 0),
    [ruleTables, drafts],
  );
  const slotFills = useMemo(() => buildTableSlotFills(tableSlotFields, slotDrafts), [tableSlotFields, slotDrafts]);
  const filledSlotRowCount = useMemo(
    () => slotFills.reduce((sum, table) => sum + (table.rows?.length || 0), 0),
    [slotFills],
  );
  const filledCount = useMemo(
    () => buildValues().length + filledRuleCellCount + filledSlotRowCount,
    [drafts, editableFields, filledRuleCellCount, filledSlotRowCount],
  );

  const updateDraft = (id: string, patch: Partial<FieldDraft>) => {
    setAutoConfirmationSuppressed(true);
    if (patch.blank === true) {
      setEvidenceBindings((current) => {
        if (!current[id]) return current;
        const copy = { ...current };
        delete copy[id];
        return copy;
      });
    }
    setDrafts((prev) => {
      const base = prev[id] || { text: '', selected: [], option: '', image: '', blank: false };
      const next = {
        ...prev,
        [id]: patch.blank === true
          ? { ...base, text: '', selected: [], option: '', image: '', blank: true }
          : { ...base, ...patch, ...(patch.blank === false ? { blank: false } : {}) },
      };
      if (totalAmountLink && id === totalAmountLink.sourceId && typeof patch.text === 'string') {
        const target = next[totalAmountLink.targetId] || { text: '', selected: [], option: '', image: '', blank: false };
        next[totalAmountLink.targetId] = { ...target, text: toChineseAmount(patch.text.trim()) || '' };
      }
      return next;
    });
  };

  const runLayoutCheck = () => {
    if (layoutCheckLoading) return;
    const api = window.yibiao?.technicalPlan;
    if (!api?.checkBidTemplateLayout) {
      setLayoutCheckError('当前环境不支持商务模板版式校验。');
      return;
    }
    setLayoutCheckLoading(true);
    setLayoutCheckError('');
    api.checkBidTemplateLayout()
      .then((result) => {
        setLayoutCheck(result?.report || null);
      })
      .catch((error) => {
        setLayoutCheck(null);
        setLayoutCheckError(error instanceof Error ? error.message : '商务模板版式校验失败');
      })
      .finally(() => setLayoutCheckLoading(false));
  };

  const toggleOption = (id: string, option: string) => {
    setAutoConfirmationSuppressed(true);
    setDrafts((prev) => {
      const draft = prev[id] || { text: '', selected: [], option: '', image: '', blank: false };
      const selected = draft.selected.includes(option)
        ? draft.selected.filter((entry) => entry !== option)
        : [...draft.selected, option];
      return { ...prev, [id]: { ...draft, selected } };
    });
  };

  const handleSave = async () => {
    const payload = buildValues();
    const ruleFills = [
      ...buildRuleTableFills(ruleTables, drafts),
      ...buildTableSlotFills(tableSlotFields, slotDrafts),
    ];
    if (!payload.length && !ruleFills.length) return;
    await onSave(payload, ruleFills);
    setAutoFillSuggestions({});
    setAutoFillSummary(null);
    setOnlyUnfilledOrReview(false);
  };

  const cancelRunningTask = async (type: string, label: string) => {
    if (!onCancelTask || cancellingTaskType) return;
    try {
      setCancellingTaskType(type);
      await onCancelTask(type, `用户取消${label}任务`);
    } catch {
      // 失败提示由调用方统一展示。
    } finally {
      setCancellingTaskType('');
    }
  };

  const renderTaskProgress = (task: BackgroundTaskState | undefined, label: string, type: string) => {
    if (!task || !['running', 'error', 'success'].includes(task.status)) return null;
    const isRunning = task.status === 'running';
    const isError = task.status === 'error';
    const progress = isRunning
      ? Math.max(5, Math.min(99, task.progress || 5))
      : isError
        ? Math.max(0, Math.min(99, task.progress || 0))
        : 100;
    const latestLog = task.logs?.[task.logs.length - 1] || '';
    const detail = isError ? (task.error || latestLog || `${label}任务失败`) : latestLog;
    return (
      <div className="grid gap-2 rounded-lg border border-line bg-surface p-3" aria-live="polite">
        <div className="flex items-center justify-between gap-2 text-xs">
          <strong className={isError ? 'text-[var(--status-danger)]' : isRunning ? 'text-brand' : 'text-[var(--status-success)]'}>
            {label} {isRunning ? '进行中' : isError ? '失败' : '完成'}
          </strong>
          <span className={isError ? 'font-extrabold text-[var(--status-danger)]' : 'font-extrabold text-brand'}>{progress}%</span>
        </div>
        <div
          className="relative h-2 overflow-hidden rounded-full bg-brand-subtle"
          role="progressbar"
          aria-label={`${label}任务进度 ${progress}%`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
        >
          <span
            className={`block h-full rounded-full transition-[width] duration-200 ${isError ? 'bg-[var(--status-danger)]' : 'bg-brand'}`}
            style={{ width: `${progress}%` }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={`m-0 min-w-0 flex-1 break-words text-xs leading-[1.6] ${isError ? 'text-[var(--status-danger)]' : 'text-ink-secondary'}`}>
            {detail || (isRunning ? `${label}正在执行…` : `${label}完成`)}
          </p>
          {isRunning && onCancelTask && (
            <Button
              variant="secondary"
              size="sm"
              type="button"
              disabled={Boolean(cancellingTaskType)}
              onClick={() => void cancelRunningTask(type, label)}
            >
              {cancellingTaskType === type ? '取消中…' : '取消任务'}
            </Button>
          )}
        </div>
      </div>
    );
  };

  // 商务审阅自动确认：仅在首次审阅（尚未回填 Word）且已有可保存字段时倒计时；
  // 任何人工修改都会停止当前这轮自动保存，避免覆盖正在编辑的值。
  const autoConfirmActive = Boolean(
    open
    && autoConfirmationEnabled
    && !autoConfirmationSuppressed
    && !hasFilled
    && !saving
    && !ruleTablesBusy
    && !autoFillRunning
    && filledCount > 0,
  );
  const { seconds: autoConfirmSeconds } = useAutoConfirmationCountdown({
    active: autoConfirmActive,
    resetKey: open ? `business-fill-review:open:${fields.length}` : 'business-fill-review:closed',
    onTimeout: () => {
      setAutoConfirmationSuppressed(true);
      void handleSave();
    },
  });

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[102] grid max-h-[min(760px,calc(100vh-40px))] w-[min(980px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-4 overflow-hidden rounded-[10px] border border-line bg-surface p-7 text-ink shadow-[var(--yb-shadow-lg)] max-[860px]:max-h-[calc(100vh-24px)] max-[860px]:w-[min(760px,calc(100vw-24px))] max-[860px]:p-5">
          <div className="flex items-start justify-between gap-[18px] max-[860px]:flex-col max-[860px]:items-stretch">
            <div className="grid min-w-0 gap-1.5">
              <Dialog.Title className="m-0 text-[24px] font-semibold leading-[1.2] tracking-[-0.03em] text-ink">填写商务模板字段</Dialog.Title>
              <Dialog.Description className="m-0 text-[13px] leading-[1.6] text-ink-secondary">
                按模板原句填写字段值；留空的字段将保持模板占位文字。保存后生成填写后的商务模板，整本导出自动使用。
              </Dialog.Description>
            </div>
            <div className="flex max-w-[420px] flex-none flex-wrap items-center justify-end gap-2 pt-0.5 max-[860px]:max-w-none max-[860px]:justify-start">
              <span
                className={`inline-flex min-h-6 items-center justify-center whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-black leading-none ${
                  hasFilled
                    ? 'border-[color:var(--status-success)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
                    : 'border-[color:var(--status-warning)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
                }`}
              >
                {hasFilled ? '已回填 Word' : '未回填'}
              </span>
              <span className="inline-flex min-h-6 items-center justify-center whitespace-nowrap rounded-full border border-brand-subtle bg-brand-subtle px-2.5 py-1 text-xs font-black leading-none text-brand">
                已填 {filledCount} / {editableFields.length + ruleTableFieldIds.size + tableSlotFields.length}
              </span>
            </div>
          </div>

          <div className="grid gap-2 rounded-lg border border-line border-l-4 border-l-brand bg-surface px-4 py-3.5">
            <span className="text-[13px] font-black text-brand">字段来自商务模板抽取：系统按模板原文候选自动生成字段清单（桌面版的语义分类由本地规则替代）。</span>
            <p className="m-0 text-[13px] leading-[1.65] text-ink-secondary">文字字段直接填写；勾选项可多选；择一字段从模板选项中选一项；附件字段可多选上传图片、从已上传图片选择或从资信库绑定证据。招标明确允许不填的选填项可勾选“留空”。</p>
            {credentialFactsSections.length > 0 && (
              <p className="m-0 text-[13px] leading-[1.65] text-ink-secondary">资信库证据：已接入 {credentialFactsSections.join('、')} 事实与证书/人员/业绩图片；从资信库选图会在字段上记录证据来源。</p>
            )}
            <div className="mt-1 inline-flex w-fit gap-1 rounded-[10px] bg-brand-subtle p-[3px]" role="tablist" aria-label="商务模板查看方式">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'form'}
                className={`cursor-pointer rounded-lg border-0 px-3.5 py-[5px] text-xs font-semibold text-brand ${view === 'form' ? 'bg-surface shadow-[var(--yb-shadow-xs)]' : 'bg-transparent'}`}
                onClick={() => setView('form')}
              >
                填写字段
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'preview'}
                className={`cursor-pointer rounded-lg border-0 px-3.5 py-[5px] text-xs font-semibold text-brand ${view === 'preview' ? 'bg-surface shadow-[var(--yb-shadow-xs)]' : 'bg-transparent'}`}
                onClick={() => setView('preview')}
              >
                版式预览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'check'}
                className={`cursor-pointer rounded-lg border-0 px-3.5 py-[5px] text-xs font-semibold text-brand ${view === 'check' ? 'bg-surface shadow-[var(--yb-shadow-xs)]' : 'bg-transparent'}`}
                onClick={() => {
                  setView('check');
                  if (!layoutCheck && !layoutCheckLoading) runLayoutCheck();
                }}
              >
                版式校验
              </button>
            </div>
            {onGenerateRuleTables && (ruleTables.length > 0 || tableSlotFields.length > 0 || editableFields.length > 0) && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  className="h-auto px-3 py-[5px] text-xs"
                  disabled={saving || ruleTablesBusy || autoFillRunning}
                  onClick={() => {
                    if (ruleTablesBusy) return;
                    setGeneratingRuleTables(true);
                    Promise.resolve(onGenerateRuleTables())
                      .catch(() => undefined)
                      .finally(() => setGeneratingRuleTables(false));
                  }}
                >
                  {ruleTablesRunning ? '正在自动编制规则表…' : generatingRuleTables ? '正在启动…' : 'AI 自动编制规则表'}
                </Button>
                {savedRuleTables && savedRuleTables.length > 0 && (
                  <span className="text-xs font-normal leading-[1.5] text-ink-secondary">
                    已保存 {savedRuleTables.length} 张规则表（{savedRuleTables.reduce((sum, table) => sum + (table.rows?.length || 0), 0)} 行，含 AI 补行/新建表）；保存普通字段时会一并保留。
                  </span>
                )}
              </div>
            )}
            {renderTaskProgress(ruleTablesTask, '规则表编制', 'bid-template-rule-tables')}
            {onAutoFill && editableFields.length > 0 && (
              <div className="grid gap-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    type="button"
                    className="h-auto px-3 py-[5px] text-xs"
                    disabled={saving || autoFillRunning || ruleTablesBusy}
                    onClick={() => {
                      if (autoFillRunning) return;
                      Promise.resolve(onAutoFill()).catch(() => undefined);
                    }}
                  >
                    {autoFillRunning ? 'AI 正在预填普通字段…' : 'AI 智能预填普通字段'}
                  </Button>
                  {autoFillSummary && (
                    <span className="text-xs leading-[1.5] text-ink-secondary">
                      候选 {autoFillSummary.candidates} · 可回填 {autoFillSummary.suggested} · 留空 {autoFillSummary.blank} · 待核对 {autoFillSummary.needsReview}
                      {autoFillSummary.skippedExisting ? ` · 跳过已填 ${autoFillSummary.skippedExisting}` : ''}
                    </span>
                  )}
                  {autoFillNeedsReviewCount > 0 && (
                    <span className="rounded-full bg-[var(--status-warning-bg)] px-2 py-1 text-[11px] font-extrabold text-[var(--status-warning)]">
                      待人工核对 {autoFillNeedsReviewCount} 项
                    </span>
                  )}
                </div>
                {renderTaskProgress(autoFillTask, '普通字段 AI 预填', 'bid-template-auto-fill')}
              </div>
            )}
          </div>

          {view === 'check' ? (
            <div className="grid gap-3">
              {layoutCheckLoading ? (
                <div className="grid min-h-40 content-center justify-items-center gap-2 rounded-lg bg-brand-subtle p-6 text-center text-[13px] text-ink-secondary">正在校验商务模板版式…</div>
              ) : layoutCheckError ? (
                <div className="grid min-h-40 content-center justify-items-center gap-2 rounded-lg bg-brand-subtle p-6 text-center text-[13px] text-ink-secondary">
                  <strong className="text-[var(--status-danger)]">版式校验失败</strong>
                  <p className="m-0">{layoutCheckError}</p>
                  <Button variant="secondary" size="lg" type="button" onClick={runLayoutCheck}>重新校验</Button>
                </div>
              ) : layoutCheck ? (
                <>
                  <div
                    className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-3 ${
                      layoutCheck.ok
                        ? 'border-[color:var(--status-success)] bg-[var(--status-success-bg)]'
                        : 'border-[color:var(--status-danger)] bg-[var(--status-danger-bg)]'
                    }`}
                  >
                    <div>
                      <strong className={`block text-[13px] ${layoutCheck.ok ? 'text-[var(--status-success)]' : 'text-[var(--status-danger)]'}`}>
                        {layoutCheck.ok
                          ? '版式校验通过'
                          : `发现 ${layoutCheck.summary.errors} 项错误、${layoutCheck.summary.warnings} 项提示`}
                      </strong>
                      <p className="mb-0 mt-1 text-xs text-ink-secondary">
                        字段 {layoutCheck.summary.fieldCount} 个 · 槽位 {layoutCheck.summary.slotCount} 处 · 规则表 {layoutCheck.summary.ruleTableCount} 张 · 页码引用 {layoutCheck.summary.pageRefCount} 处
                      </p>
                    </div>
                    <Button variant="secondary" size="lg" type="button" onClick={runLayoutCheck}>重新校验</Button>
                  </div>
                  {layoutCheck.issues.length > 0 ? (
                    <ul className="m-0 grid list-none gap-2 p-0">
                      {layoutCheck.issues.map((issue, index) => (
                        <li
                          key={`${issue.code}-${index}`}
                          className={`flex items-start gap-2 rounded-[10px] border px-3 py-2.5 text-xs leading-[1.6] text-brand ${
                            issue.severity === 'error'
                              ? 'border-[var(--status-danger-bg)] bg-[var(--status-danger-bg)]'
                              : 'border-brand-subtle bg-brand-subtle'
                          }`}
                        >
                          <span
                            className={`flex-none rounded-md px-1.5 py-px text-[11px] font-semibold ${
                              issue.severity === 'error'
                                ? 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
                                : issue.severity === 'warning'
                                  ? 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
                                  : 'bg-brand-subtle text-brand'
                            }`}
                          >
                            {issue.severity === 'error' ? '错误' : issue.severity === 'warning' ? '提示' : '说明'}
                          </span>
                          <span>{issue.message}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="m-0 text-xs leading-[1.5] text-ink-secondary">当前模板的字段槽位、规则表行列与页码引用均未发现问题。</p>
                  )}
                </>
              ) : (
                <div className="grid min-h-40 content-center justify-items-center gap-2 rounded-lg bg-brand-subtle p-6 text-center text-[13px] text-ink-secondary">尚未校验，点击“重新校验”。</div>
              )}
            </div>
          ) : view === 'preview' ? (
            layoutLoading ? (
              <div className="grid min-h-40 content-center justify-items-center gap-2 rounded-lg bg-brand-subtle p-6 text-center text-[13px] text-ink-secondary">正在读取商务模板版式…</div>
            ) : layoutError ? (
              <div className="grid min-h-40 content-center justify-items-center gap-2 rounded-lg bg-brand-subtle p-6 text-center text-[13px] text-ink-secondary">
                <strong className="text-[var(--status-danger)]">无法读取版式预览</strong>
                <p className="m-0">{layoutError}</p>
                <Button variant="secondary" size="lg" type="button" onClick={() => setView('form')}>返回填写字段</Button>
              </div>
            ) : layout ? (
              <BusinessTemplateLayoutPreview layout={layout} fields={fields} drafts={drafts} />
            ) : (
              <div className="grid min-h-40 content-center justify-items-center gap-2 rounded-lg bg-brand-subtle p-6 text-center text-[13px] text-ink-secondary">暂无版式数据，请重新抽取商务模板。</div>
            )
          ) : editableFields.length > 0 || ruleTables.length > 0 || tableSlotFields.length > 0 ? (
            <div className="grid min-h-0 content-start gap-3.5 overflow-auto pr-1">
              {ruleTables.length > 0 && (
                <BusinessTemplateRuleTables
                  tables={ruleTables}
                  fields={fields}
                  drafts={drafts}
                  disabled={saving}
                  onDraftChange={(id, patch) => updateDraft(id, patch)}
                />
              )}
              {tableSlotFields.length > 0 && (
                <BusinessTemplateTableSlots
                  fields={tableSlotFields}
                  drafts={slotDrafts}
                  disabled={saving}
                  onChange={(id, next) => {
                    setAutoConfirmationSuppressed(true);
                    setSlotDrafts((prev) => ({ ...prev, [id]: next }));
                  }}
                />
              )}
              {editableFields.length > 0 && (
                <>
                  <div>
                    <div className="flex flex-wrap items-center gap-3">
                      <Input
                        type="search"
                        value={keyword}
                        onChange={(event) => setKeyword(event.target.value)}
                        placeholder="搜索字段名称、章节或原句"
                        aria-label="搜索模板字段"
                        className="h-9 min-w-[220px] flex-1 rounded-lg border-brand-subtle bg-surface"
                      />
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={onlyUnfilledOrReview}
                          onChange={(event) => setOnlyUnfilledOrReview(event.target.checked)}
                        />
                        <span>仅看未填/待核对</span>
                      </label>
                    </div>
                  </div>
                  {groups.length ? (
                    groups.map(([section, list]) => (
                  <section className="overflow-hidden rounded-lg border border-line bg-surface" key={section}>
                    <h3 className="m-0 border-b border-line bg-brand-subtle px-3.5 py-2.5 text-[13px] font-extrabold text-brand">{section}</h3>
                    <div className="grid">
                      {list.map((field) => {
                        const kind = resolveFieldKind(field);
                        const draft = drafts[field.id] || { text: '', selected: [], option: '', image: '', blank: false };
                        const autoFillMeta = autoFillSuggestions[field.id];
                        const evidenceSources = autoFillMeta
                          ? Array.from(new Set(autoFillMeta.evidence.map((entry) => entry.source)))
                          : [];
                        return (
                          <div
                            className="grid grid-cols-[minmax(220px,0.9fr)_minmax(0,1.1fr)] items-center gap-3 border-b border-brand-subtle px-3.5 py-2.5 last:border-b-0"
                            key={field.id}
                          >
                            <div className="grid min-w-0 gap-1">
                              <strong className="text-[13px] text-ink">{field.name}</strong>
                              {autoFillMeta?.needsReview && (
                                <em className="inline-block w-fit rounded-full bg-[var(--status-warning-bg)] px-2 py-px text-[11px] font-extrabold not-italic text-[var(--status-warning)]">待人工核对</em>
                              )}
                              {autoFillMeta && evidenceSources.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1">
                                  {evidenceSources.map((source) => {
                                    const evidence = autoFillMeta.evidence.filter((entry) => entry.source === source);
                                    const title = evidence
                                      .map((entry) => [entry.ref, entry.quote].filter(Boolean).join('：'))
                                      .filter(Boolean)
                                      .join('\n');
                                    return (
                                      <span
                                        key={source}
                                        title={title || undefined}
                                        className="inline-flex w-fit items-center rounded-full border border-brand-subtle bg-surface px-2 py-px text-[11px] text-brand"
                                      >
                                        依据：{AUTO_FILL_EVIDENCE_LABELS[source] || source}
                                      </span>
                                    );
                                  })}
                                  <span className="text-[11px] text-ink-muted">置信度 {Math.round((autoFillMeta.confidence || 0) * 100)}%</span>
                                </div>
                              )}
                              {autoFillMeta?.reason && (
                                <small className={`text-[11px] leading-[1.5] ${autoFillMeta.needsReview ? 'text-[var(--status-warning)]' : 'text-ink-secondary'}`}>
                                  {autoFillMeta.reason}
                                </small>
                              )}
                              {field.signature && (
                                <em className="inline-block w-fit rounded-full bg-[var(--status-warning-bg)] px-2 py-px text-[11px] not-italic text-[var(--status-warning)]">线下签章</em>
                              )}
                              {field.fill_by === 'manual' && !field.signature && (
                                <em className="inline-block w-fit rounded-full bg-[var(--status-warning-bg)] px-2 py-px text-[11px] not-italic text-[var(--status-warning)]">人工填写</em>
                              )}
                              {totalAmountLink?.targetId === field.id && (
                                <em className="inline-block w-fit rounded-full bg-[var(--status-warning-bg)] px-2 py-px text-[11px] not-italic text-[var(--status-warning)]">由总价小写联动</em>
                              )}
                              {field.context && <code className="truncate text-xs text-ink-secondary [font-family:inherit]" title={field.context}>{field.context}</code>}
                              {field.fill_by !== 'rule' && field.kind !== 'table' && (
                                <label className="inline-flex cursor-pointer items-center gap-1 text-xs text-ink-secondary" title="仅招标文件或原表明确允许“如不适用可不填/若无则无需填写”的选填项使用；必填项缺失请留空不填并由模板保留待填写提示。">
                                  <input
                                    type="checkbox"
                                    checked={draft.blank}
                                    disabled={saving}
                                    onChange={(event) => updateDraft(field.id, { blank: event.target.checked })}
                                  />
                                  <span>留空（选填）</span>
                                </label>
                              )}
                            </div>
                            <div>
                              {draft.blank ? (
                                <span className="text-xs text-ink-secondary">已设置留空：回填时清除该字段占位与底色，保留内容控件。</span>
                              ) : kind === 'choice' && field.options?.length ? (
                                <div className="flex flex-wrap gap-x-3.5 gap-y-2">
                                  {field.options.map((option) => (
                                    <label key={option} className="inline-flex items-center gap-1.5 text-[13px] text-ink">
                                      <input
                                        type="checkbox"
                                        checked={draft.selected.includes(option)}
                                        onChange={() => toggleOption(field.id, option)}
                                      />
                                      <span>{option}</span>
                                    </label>
                                  ))}
                                </div>
                              ) : kind === 'select' && field.options?.length ? (
                                <Select
                                  value={draft.option}
                                  onChange={(event) => updateDraft(field.id, { option: event.target.value })}
                                  className="h-[34px] rounded-[10px] border-brand-subtle bg-surface px-2.5"
                                >
                                  <option value="">请选择</option>
                                  {field.options.map((option) => (
                                    <option key={option} value={option}>{option}</option>
                                  ))}
                                </Select>
                              ) : kind === 'attachment' ? (
                                <BusinessTemplateAttachmentField
                                  fieldId={field.id}
                                  fieldName={field.name}
                                  value={draft.image}
                                  disabled={saving}
                                  assetImages={assetImages}
                                  assetsLoading={assetsLoading}
                                  assetsError={assetsError}
                                  attachments={attachments}
                                  binding={evidenceBindings[field.id] || null}
                                  onChange={(path) => updateDraft(field.id, { image: path })}
                                  onBindingChange={(nextBinding) => {
                                    setEvidenceBindings((current) => {
                                      const copy = { ...current };
                                      if (nextBinding) copy[field.id] = nextBinding;
                                      else delete copy[field.id];
                                      return copy;
                                    });
                                  }}
                                  onAttachmentsChange={(nextAttachments) => setAttachments(nextAttachments)}
                                />
                              ) : (
                                <Input
                                  type="text"
                                  value={draft.text}
                                  onChange={(event) => updateDraft(field.id, { text: event.target.value })}
                                  placeholder={totalAmountLink?.targetId === field.id
                                    ? '由投标总价（小写）自动换算'
                                    : field.instruction || '请输入字段值'}
                                  readOnly={totalAmountLink?.targetId === field.id}
                                  title={totalAmountLink?.targetId === field.id ? `由「${totalAmountLink.sourceName}」自动换算大写金额` : undefined}
                                  className="h-[34px] rounded-[10px] border-brand-subtle bg-surface px-2.5"
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                    ))
                  ) : (
                    <div className="p-6 text-center text-[13px] text-ink-secondary">没有匹配的字段</div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="grid min-h-[360px] content-center justify-items-center bg-surface p-12 text-center">
              <strong className="text-xl text-ink">暂无可填字段</strong>
              <p className="mb-0 mt-3 max-w-[520px] leading-[1.8] text-ink-secondary">当前商务模板未扫描到可填字段；请确认招标原件含可填写的表格或下划线占位，或重新抽取商务模板。</p>
            </div>
          )}

          <div className="flex items-center justify-between gap-4 pt-0.5 max-[860px]:flex-col max-[860px]:items-stretch">
            <div className="flex min-w-0 flex-col gap-1.5">
              <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">保存会调用 Open XML 助手回填字段并覆盖上一次填写结果。</p>
              {filledCount > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
                  <label className="inline-flex items-center gap-2">
                    <Switch.Root
                      checked={autoConfirmationEnabled}
                      disabled={saving}
                      onCheckedChange={(checked) => setAutoConfirmationEnabled(checked)}
                      aria-label="自动确认商务模板字段值"
                      className="relative h-5 w-9 shrink-0 rounded-full border border-line-strong bg-surface-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[state=checked]:border-brand data-[state=checked]:bg-brand disabled:opacity-50"
                    >
                      <Switch.Thumb className="block h-3.5 w-3.5 translate-x-[3px] rounded-full bg-surface shadow-sm transition-transform data-[state=checked]:translate-x-[19px]" />
                    </Switch.Root>
                    <span>自动确认</span>
                  </label>
                  {autoConfirmActive && (
                    <span className="text-ink-muted" aria-live="polite">
                      {autoConfirmSeconds > 0
                        ? `${autoConfirmSeconds} 秒后自动采用当前字段值并回填 Word`
                        : '即将自动采用当前字段值并回填 Word'}
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="flex flex-none gap-2.5 max-[860px]:justify-end">
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg" type="button" disabled={saving}>取消</Button>
              </Dialog.Close>
              <Button
                variant="primary"
                size="lg"
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || ruleTablesBusy || autoFillRunning || filledCount === 0}
              >
                {saving ? '正在回填 Word' : `保存并回填 Word（${filledCount}）`}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
