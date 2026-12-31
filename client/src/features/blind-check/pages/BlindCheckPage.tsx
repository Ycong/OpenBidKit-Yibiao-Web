import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useProject } from '../../../app/ProjectContext';
import { useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  Input,
  PageHeader,
  Select,
  Tabs,
  Textarea,
} from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';
import { blindCheckApi, type BlindCheckWebState } from '../../../shared/api/blind-check';
import { sseManager } from '../../../shared/api/sse';
import { formatFileSize } from '../format';
import { fixGroups } from '../fixItems';
import {
  fieldSourceNote,
  presetFieldLabel,
  presetFieldValueText,
  presetSections,
  presetTabs,
  presetTabPending,
  presetTabSummary,
  readProfileValue,
  SIZE_CHOICES,
  writeProfileValue,
  type PresetField,
} from '../presetFields';
import type {
  BlindCheckCategory,
  BlindCheckClause,
  BlindCheckClauseStatus,
  BlindCheckCredentialWord,
  BlindCheckFixItem,
  BlindCheckFindingGroup,
  BlindCheckIssue,
  BlindCheckPreset,
  BlindCheckPresetSource,
  BlindCheckPresetTab,
  BlindCheckProfile,
  BlindCheckResultTab,
  BlindCheckSeverity,
  BlindCheckStep,
  BlindCheckTaskState,
  BlindCheckTenderSources,
} from '../types';

const STEPS: Array<{ id: BlindCheckStep; label: string; hint: string }> = [
  { id: 'upload', label: '选择标书', hint: '上传待检查的 .docx 副本' },
  { id: 'preset', label: '格式要求', hint: '选择或编辑检查预设' },
  { id: 'results', label: '检查结果', hint: '查看风险与问题位置' },
  { id: 'fix', label: '自动修复', hint: '勾选修复项并下载副本' },
];

const CATEGORY_LABELS: Record<BlindCheckCategory, string> = {
  privacy: '隐私与匿名',
  structure: '结构',
  page: '页面',
  paragraph: '段落',
  font: '字体',
  text: '标点空格',
  table: '表格',
  consistency: '一致性',
  image: '图片',
  other: '其他',
};

const SEVERITY_LABELS: Record<BlindCheckSeverity, string> = {
  high: '高风险',
  medium: '中风险',
  low: '低风险',
};

const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';
const PANEL = 'grid gap-4 px-[26px] pb-6 pt-[22px]';
const PANEL_HEAD = 'flex items-start justify-between gap-[18px] max-[900px]:flex-col';
const PANEL_HEAD_P = 'mt-1 max-w-[480px] text-right text-[13px] leading-[1.6] text-ink-secondary max-[900px]:max-w-none max-[900px]:text-left';
const ACTION_ROW = 'flex flex-wrap items-center gap-2.5';
const EMPTY_BOX = 'rounded-lg border border-dashed border-line bg-surface-subtle px-4 py-7 text-center text-ink-secondary';
const GROUP_LIST = 'grid gap-2';
const GROUP_DETAIL = 'grid gap-2.5 pb-3.5 pl-[38px] pr-4';
const LOCATION_HEADING = 'mb-1.5 text-xs font-semibold text-ink-secondary';
const LOCATION = 'rounded-md border-l-[3px] border-brand/35 bg-surface-subtle px-3 py-[9px] text-xs [&+&]:mt-1.5';
const LOCATION_P = 'mt-1 leading-[1.5] text-ink-secondary';
const RULE_TITLE = 'm-0 text-xs text-ink-secondary';
const SEVERITY_TONE: Record<BlindCheckSeverity, 'danger' | 'warning' | 'brand'> = {
  high: 'danger',
  medium: 'warning',
  low: 'brand',
};
const SUMMARY_VALUE_CLASS: Record<BlindCheckSeverity | 'total', string> = {
  high: 'text-[var(--status-danger)]',
  medium: 'text-[var(--status-warning)]',
  low: 'text-brand',
  total: 'text-ink',
};
const CLAUSE_TONE: Record<BlindCheckClauseStatus, 'success' | 'danger' | 'warning'> = {
  pass: 'success',
  fail: 'danger',
  unknown: 'warning',
};
const CLAUSE_SURFACE: Record<BlindCheckClauseStatus, string> = {
  pass: 'border-line bg-surface-subtle',
  fail: 'border-[var(--status-danger)]/20 bg-[var(--status-danger-bg)]',
  unknown: 'border-[var(--status-warning)]/25 bg-[var(--status-warning-bg)]',
};
const TASK_STATUS_BADGE: Record<BlindCheckTaskState['status'], string> = {
  running: 'bg-brand-subtle text-brand',
  success: 'bg-[var(--status-success-bg)] text-[var(--status-success)]',
  error: 'bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
};
const TASK_STATUS_BORDER: Record<BlindCheckTaskState['status'], string> = {
  running: 'border-brand-subtle',
  success: 'border-line',
  error: 'border-[var(--status-danger)]/25',
};

const RESULT_TABS: Array<{ id: BlindCheckResultTab; label: string }> = [
  { id: 'all', label: '全部' },
  ...Object.entries(CATEGORY_LABELS).map(([id, label]) => ({ id: id as BlindCheckCategory, label })),
];

const EMPTY_STATE: BlindCheckWebState = {
  step: 'upload',
  presetId: 'builtin-general',
  presetTab: 'page',
  resultTab: 'all',
  useCredentialWords: false,
  aiReviewEnabled: false,
  fixAiEnabled: true,
  file: null,
  result: { status: 'idle', groups: [] },
  review: { status: 'idle' },
  issues: [],
  fixRules: [],
  fixResult: { status: 'idle', groups: [] },
  currentSignature: null,
  resultStale: false,
  fixStale: false,
  fixedDocumentAvailable: false,
};

type BlindCheckTaskField = 'checkTask' | 'reviewTask' | 'fixTask' | 'extractionTask';

const TASK_ITEMS: Array<{ field: BlindCheckTaskField; label: string; busy: 'check' | 'review' | 'fix' | 'extract' }> = [
  { field: 'checkTask', label: '程序检查', busy: 'check' },
  { field: 'reviewTask', label: 'AI 复核', busy: 'review' },
  { field: 'fixTask', label: '自动修复', busy: 'fix' },
  { field: 'extractionTask', label: 'AI 预设提取', busy: 'extract' },
];

function errorMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: unknown } } } | null)?.response?.data;
  return String(data?.error || (error instanceof Error ? error.message : '')) || fallback;
}

function TaskProgressPanel({ state, cancelingField, onCancel }: { state: BlindCheckWebState; cancelingField: BlindCheckTaskField | null; onCancel: (field: BlindCheckTaskField) => void }) {
  const items = TASK_ITEMS
    .map((item) => ({ ...item, task: state[item.field] }))
    .filter((item): item is (typeof TASK_ITEMS)[number] & { task: BlindCheckTaskState } => Boolean(item.task));
  if (!items.length) return null;
  const statusLabel = (task: BlindCheckTaskState) => (task.status === 'running' ? '运行中' : task.status === 'success' ? '已完成' : '失败');
  const ordered = [...items].sort((left, right) => (left.task.status === 'running' ? 0 : 1) - (right.task.status === 'running' ? 0 : 1));
  return (
    <section className="mb-[18px] grid gap-2.5 rounded-lg border border-line bg-surface-subtle px-[18px] py-3.5" aria-live="polite">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className={SECTION_KICKER}>任务进度</span>
        <small className="text-xs text-ink-secondary">展示最近一次任务日志；页面刷新后会从服务器恢复。</small>
      </div>
      <div className="grid gap-2">
        {ordered.map((item) => {
          const task = item.task;
          return (
            <details
              key={item.field}
              className={`rounded-lg border bg-surface px-3 py-[9px] ${TASK_STATUS_BORDER[task.status]}`}
              open={task.status === 'running' ? true : undefined}
            >
              <summary className="flex cursor-pointer list-none items-center gap-2.5 [&::-webkit-details-marker]:hidden">
                <strong className="text-[13px]">{item.label}</strong>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${TASK_STATUS_BADGE[task.status]}`}>{statusLabel(task)}</span>
                <span className="ml-auto text-xs tabular-nums text-ink-secondary">{task.progress}%</span>
              </summary>
              <div className="mt-[9px] h-1.5 overflow-hidden rounded-full bg-surface-subtle" aria-hidden="true">
                <span
                  className={`block h-full rounded-[inherit] transition-[width] duration-300 ${task.status === 'error' ? 'bg-[var(--status-danger)]' : 'bg-surface'}`}
                  style={{ width: `${Math.max(0, Math.min(100, task.progress))}%` }}
                />
              </div>
              <div className={`mt-[7px] text-[11px] leading-[1.5] ${task.status === 'error' ? 'text-[var(--status-danger)]' : 'text-ink-secondary'}`}>
                开始 {task.started_at ? new Date(task.started_at).toLocaleString('zh-CN', { hour12: false }) : '-'}
                {task.error ? ` · ${task.error}` : ''}
              </div>
              {task.status === 'running' && (
                <div className="mt-2 flex justify-end">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={cancelingField === item.field}
                    onClick={() => onCancel(item.field)}
                  >
                    {cancelingField === item.field ? '正在取消…' : '取消任务'}
                  </Button>
                </div>
              )}
              <div className="mt-2 grid max-h-[180px] gap-[3px] overflow-auto rounded-lg bg-surface-subtle px-2.5 py-2 text-xs leading-[1.55] text-ink-secondary">
                {task.logs.length ? task.logs.map((log, index) => <div key={`${index}-${log}`}>{log}</div>) : <div>暂无日志</div>}
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}


function formatDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return '-';
  return milliseconds >= 1000 ? `${(milliseconds / 1000).toFixed(2)}s` : `${Math.round(milliseconds)}ms`;
}

function blurOnEnter(event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void {
  if (event.key === 'Enter' && !event.shiftKey) event.currentTarget.blur();
}

function NumberEditor({ field, value, disabled, onCommit }: { field: PresetField; value: number | null; disabled: boolean; onCommit: (value: number | null) => void }) {
  const [draft, setDraft] = useState(value === null || value === undefined ? '' : String(value));
  useEffect(() => {
    setDraft(value === null || value === undefined ? '' : String(value));
  }, [value]);
  const commit = () => {
    const text = draft.trim();
    if (!text) {
      if (value !== null) onCommit(null);
      return;
    }
    const next = Number(text);
    if (!Number.isFinite(next) || (field.min !== undefined && next < field.min) || (field.max !== undefined && next > field.max)) {
      setDraft(value === null || value === undefined ? '' : String(value));
      return;
    }
    if (next !== value) onCommit(next);
  };
  return (
    <div className="flex items-center gap-1.5">
      <Input
        type="number"
        inputMode="decimal"
        step="any"
        value={draft}
        placeholder={field.nullLabel || '不检查'}
        disabled={disabled}
        aria-label={field.label}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={blurOnEnter}
        onBlur={commit}
      />
      {field.unit && <em className="flex-none text-xs not-italic text-ink-secondary">{field.unit}</em>}
    </div>
  );
}

function TextEditor({ field, value, disabled, onCommit }: { field: PresetField; value: string | null; disabled: boolean; onCommit: (value: string | null) => void }) {
  const [draft, setDraft] = useState(value || '');
  useEffect(() => {
    setDraft(value || '');
  }, [value]);
  const commit = () => {
    const next = draft.trim() || null;
    if (next !== (value || null)) onCommit(next);
  };
  return (
    <Input
      type="text"
      value={draft}
      list={field.kind === 'font' ? 'blind-check-font-list' : undefined}
      placeholder={field.nullLabel || (field.kind === 'font' ? '填写字体名称' : '')}
      disabled={disabled}
      aria-label={field.label}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={blurOnEnter}
      onBlur={commit}
    />
  );
}

function WordsEditor({ field, value, disabled, onCommit }: { field: PresetField; value: string[]; disabled: boolean; onCommit: (value: string[]) => void }) {
  const [draft, setDraft] = useState(value.join('\n'));
  useEffect(() => {
    setDraft(value.join('\n'));
  }, [value]);
  const commit = () => {
    const next = Array.from(new Set(draft.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)));
    if (next.join('\n') !== value.join('\n')) onCommit(next);
  };
  return (
    <Textarea
      rows={5}
      className="min-h-[104px] resize-y leading-[1.6]"
      value={draft}
      placeholder="每行一个"
      disabled={disabled}
      aria-label={field.label}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
    />
  );
}

function FieldEditor({ field, profile, disabled, onCommit }: { field: PresetField; profile: BlindCheckProfile; disabled: boolean; onCommit: (value: unknown) => void }) {
  const value = readProfileValue(profile, field.path);
  if (field.kind === 'switch') {
    return (
      <label className="inline-flex items-center gap-2 text-[13px] text-ink-secondary">
        <input type="checkbox" className="h-4 w-4 accent-brand" checked={value === true} disabled={disabled} onChange={(event) => onCommit(event.target.checked)} aria-label={field.label} />
        <span>{value === true ? '开启' : '关闭'}</span>
      </label>
    );
  }
  if (field.kind === 'number') {
    return <NumberEditor field={field} value={(value as number | null) ?? null} disabled={disabled} onCommit={onCommit} />;
  }
  if (field.kind === 'words') {
    return <WordsEditor field={field} value={Array.isArray(value) ? value.map(String) : []} disabled={disabled} onCommit={onCommit} />;
  }
  if (field.kind === 'font') {
    return <TextEditor field={field} value={typeof value === 'string' ? value : null} disabled={disabled} onCommit={onCommit} />;
  }
  if (field.kind === 'size') {
    return (
      <Select value={value === null || value === undefined ? '' : String(value)} disabled={disabled} onChange={(event) => onCommit(event.target.value === '' ? null : Number(event.target.value))} aria-label={field.label}>
        <option value="">{field.nullLabel || '不检查'}</option>
        {SIZE_CHOICES.map((choice) => (
          <option key={choice.label} value={choice.value}>{choice.label}</option>
        ))}
      </Select>
    );
  }
  if (field.kind === 'select') {
    return (
      <Select value={value === null || value === undefined ? '' : String(value)} disabled={disabled} onChange={(event) => onCommit(event.target.value === '' ? null : event.target.value)} aria-label={field.label}>
        {field.nullLabel && <option value="">{field.nullLabel}</option>}
        {(field.options || []).map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </Select>
    );
  }
  // tristate / bold：null 用空串表示
  const selected = value === null || value === undefined ? '' : value ? 'true' : 'false';
  return (
    <Select value={selected} disabled={disabled} onChange={(event) => onCommit(event.target.value === '' ? null : event.target.value === 'true')} aria-label={field.label}>
      <option value="">{field.nullLabel || '不检查'}</option>
      <option value="true">{field.trueLabel || '是'}</option>
      <option value="false">{field.falseLabel || '否'}</option>
    </Select>
  );
}

/** 字段下方的 AI 出处：值未被用户改动时显示原文依据；招标文件未要求而设为不检查的，标出“招标文件未要求”。 */
function FieldSource({ field, profile, source }: { field: PresetField; profile: BlindCheckProfile; source?: BlindCheckPresetSource }) {
  const note = source ? fieldSourceNote(profile, source, field.path) : null;
  if (!note) return null;
  if (note.kind === 'evidence') {
    const { extracted } = note;
    const evidence = extracted.evidence ? `：「${extracted.evidence}」` : '';
    return (
      <small className={`block text-xs leading-[1.55] ${extracted.verified ? 'text-ink-secondary' : 'text-[var(--status-warning)]'}`}>
        <em className="mr-1.5 inline-block rounded-[5px] bg-brand-subtle px-[5px] text-[11px] font-bold not-italic leading-[1.6] text-brand">AI</em>
        {extracted.verified
          ? `依据：「${extracted.evidence}」`
          : extracted.issue
            ? `${extracted.issue}，请重点核对${evidence}`
            : `原文中未找到依据，请重点核对${evidence}`}
      </small>
    );
  }
  if (note.kind === 'related') {
    return <small className="block text-xs leading-[1.55] text-[var(--status-warning)]">{`原文有相关要求但没有对应设置，请核对后设置：「${note.sentence}」`}</small>;
  }
  return <small className="block text-xs leading-[1.55] text-ink-secondary">招标文件未要求，不检查</small>;
}

function formatExtractionTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { hour12: false });
}

/** AI 生成预设的提取说明，展示各页签字段下放不下的内容：来源概况、疑似漏提、人工核对条款、已忽略结果与补充说明。 */
function ExtractionNotice({ source, profile }: { source: BlindCheckPresetSource; profile: BlindCheckProfile }) {
  const time = formatExtractionTime(source.extractedAt);
  const omissions = (source.omissions || []).filter((item) => !item.fields.some((path) => source.unspecified.includes(path)));
  return (
    <section className="grid gap-3.5 rounded-lg border border-line bg-surface-subtle p-4 text-[13px] leading-[1.65]">
      <div className="flex flex-wrap items-baseline gap-2">
        <strong>AI 提取说明</strong>
        <small className="text-xs leading-[1.5] text-ink-secondary">
          {`来源：「${source.tenderName}」${time ? ` · ${time}` : ''}。AI 提取了 ${Object.keys(source.fields).length} 项格式要求，取值和原文依据显示在各页签对应设置下方；未通过核对或疑似漏提的项，所在页签标有“待核对”。`}
          {source.unspecified.length > 0 && '招标文件没写的项已设为不检查，其中字体、字号、对齐等格式项由一致性检查按全文多数给出建议。'}
        </small>
      </div>
      {omissions.length > 0 && (
        <div className="grid gap-1.5">
          <strong className="text-[13px]">原文还提到以下要求，但没有提取到对应设置（可能是 AI 漏提），请核对相关设置：</strong>
          <ul className="m-0 grid list-none gap-1.5 pl-5">
            {omissions.map((item) => (
              <li key={item.topic} className="pl-0.5">
                {`${item.topic}：「${item.sentence}」`}
                <small className="mt-0.5 block text-xs leading-[1.55] text-ink-secondary">
                  {`相关设置：${item.fields.map((path) => `${presetFieldLabel(path)}（${presetFieldValueText(profile, path)}）`).join('、')}`}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
      {source.manual.length > 0 && (
        <div className="grid gap-1.5">
          <strong className="text-[13px]">以下要求无法自动检查，请人工核对：</strong>
          <ul className="m-0 grid list-none gap-1.5 pl-5">
            {source.manual.map((item, index) => {
              const related = source.manualFields?.[index] || [];
              return (
                <li key={item} className="pl-0.5">
                  {item}
                  {related.length > 0 && (
                    <small className="mt-0.5 block text-xs leading-[1.55] text-ink-secondary">
                      {`相关设置：${related.map((path) => `${presetFieldLabel(path)}（${presetFieldValueText(profile, path)}）`).join('、')}`}
                    </small>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {source.dropped.length > 0 && (
        <p className="m-0">
          <strong>未能识别、已忽略的提取结果：</strong>
          {source.dropped.join('；')}
        </p>
      )}
      {source.notes && (
        <p className="m-0">
          <strong>补充说明：</strong>
          {source.notes}
        </p>
      )}
    </section>
  );
}

function SummaryCards({ summary }: { summary?: { high: number; medium: number; low: number; total: number } | null }) {
  if (!summary) return null;
  const cardClass = 'grid gap-1 rounded-lg border border-line bg-surface-subtle px-4 py-3.5';
  const valueClass = 'text-2xl leading-[1.1] tabular-nums';
  const unitClass = 'ml-1 text-xs font-normal text-ink-secondary';
  return (
    <div className="grid grid-cols-4 gap-2.5 max-[900px]:grid-cols-2">
      {(['high', 'medium', 'low'] as const).map((severity) => (
        <article className={cardClass} key={severity}>
          <span className="text-xs text-ink-secondary">{SEVERITY_LABELS[severity]}</span>
          <strong className={`${valueClass} ${SUMMARY_VALUE_CLASS[severity]}`}>{summary[severity]}<small className={unitClass}>处</small></strong>
        </article>
      ))}
      <article className={cardClass}>
        <span className="text-xs text-ink-secondary">合计</span>
        <strong className={`${valueClass} ${SUMMARY_VALUE_CLASS.total}`}>{summary.total}<small className={unitClass}>处</small></strong>
      </article>
    </div>
  );
}

function FindingGroupList({ groups, emptyText }: { groups: BlindCheckFindingGroup[]; emptyText: string }) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  if (!groups.length) {
    return <div className={EMPTY_BOX}>{emptyText}</div>;
  }
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return (
    <div className={GROUP_LIST}>
      {groups.map((group, index) => {
        const key = group.id || `${group.ruleId}-${index}`;
        const open = expanded.has(key);
        return (
          <article className="overflow-hidden rounded-lg border border-line bg-surface" key={key}>
            <button type="button" className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-3 text-left text-ink hover:bg-surface-subtle" onClick={() => toggle(key)} aria-expanded={open}>
              <span className="w-3.5 flex-none text-xs text-ink-muted" aria-hidden="true">{open ? '▾' : '▸'}</span>
              <Badge tone={SEVERITY_TONE[group.severity]} className="flex-none">{SEVERITY_LABELS[group.severity] || group.severity}</Badge>
              <strong className="flex-[1_1_auto] overflow-hidden text-ellipsis whitespace-nowrap text-sm" title={group.message}>{group.message}</strong>
              <Badge tone="neutral" className="flex-none">{CATEGORY_LABELS[group.category] || group.category}</Badge>
              {group.candidate && <Badge tone="neutral" className="flex-none">候选</Badge>}
              <span className="flex-none text-xs tabular-nums text-ink-secondary">{group.count} 处</span>
            </button>
            {open && (
              <div className={GROUP_DETAIL}>
                {group.ruleTitle && <p className={RULE_TITLE}>{group.ruleTitle} <code className="ml-1.5 text-[11px]">{group.ruleId}</code></p>}
                {group.items && group.items.length > 0 && (
                  <div>
                    <h4 className={LOCATION_HEADING}>出现位置（{group.items.length}）</h4>
                    {group.items.slice(0, 50).map((item, itemIndex) => (
                      <div className={LOCATION} key={`${item.where}-${itemIndex}`}>
                        <strong className="text-ink">{item.where}</strong>
                        <blockquote className="mt-[5px] whitespace-pre-wrap break-words leading-[1.6] text-ink-secondary">{item.text || '（空）'}</blockquote>
                        {item.detail && <p className={LOCATION_P}>{item.detail}</p>}
                        {item.locator && <code className="mt-1 inline-block text-[11px] text-ink-muted">{item.locator}</code>}
                      </div>
                    ))}
                    {group.items.length > 50 && <p className="mt-1.5 text-xs text-ink-muted">另有 {group.items.length - 50} 处未展示，完整列表可查看结果文件或修复后重新检查。</p>}
                  </div>
                )}
                {group.samples && group.samples.length > 0 && (
                  <div>
                    <h4 className={LOCATION_HEADING}>样例（{group.samples.length}）</h4>
                    {group.samples.map((sample, sampleIndex) => (
                      <div className={LOCATION} key={`${sample.where}-${sampleIndex}`}>
                        <strong className="text-ink">{sample.where}</strong>
                        <blockquote className="mt-[5px] whitespace-pre-wrap break-words leading-[1.6] text-ink-secondary">{sample.text || '（空）'}</blockquote>
                        {sample.detail && <p className={LOCATION_P}>{sample.detail}</p>}
                        {sample.origin && <p className={LOCATION_P}>来源：{sample.origin}</p>}
                        {sample.hint && <p className={LOCATION_P}>修改建议：{sample.hint}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

function IssueList({ issues, emptyText }: { issues: BlindCheckIssue[]; emptyText: string }) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  if (!issues.length) return <div className={EMPTY_BOX}>{emptyText}</div>;
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return (
    <div className={GROUP_LIST}>
      {issues.map((issue) => {
        const open = expanded.has(issue.id);
        return (
          <article className="overflow-hidden rounded-lg border border-line bg-surface" key={issue.id}>
            <button type="button" className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-3 text-left text-ink hover:bg-surface-subtle" onClick={() => toggle(issue.id)} aria-expanded={open}>
              <span className="w-3.5 flex-none text-xs text-ink-muted" aria-hidden="true">{open ? '▾' : '▸'}</span>
              <Badge tone={SEVERITY_TONE[issue.severity]} className="flex-none">{SEVERITY_LABELS[issue.severity] || issue.severity}</Badge>
              <strong className="flex-[1_1_auto] overflow-hidden text-ellipsis whitespace-nowrap text-sm" title={issue.message}>{issue.message}</strong>
              {issue.uncertain && <Badge tone="neutral" className="flex-none">需人工确认</Badge>}
              <Badge tone="neutral" className="flex-none">{CATEGORY_LABELS[issue.category] || issue.category}</Badge>
              {issue.kind === 'ai' && <Badge tone="neutral" className="flex-none">AI 补充</Badge>}
              <span className="flex-none text-xs tabular-nums text-ink-secondary">{issue.count} 处</span>
            </button>
            {open && (
              <div className={GROUP_DETAIL}>
                {issue.requirements.length > 0 && (
                  <div>
                    <h4 className={LOCATION_HEADING}>招标要求</h4>
                    {issue.requirements.map((requirement, index) => (
                      <div className={LOCATION} key={index}>
                        <blockquote className="mt-[5px] whitespace-pre-wrap break-words leading-[1.6] text-ink-secondary">{requirement.text}</blockquote>
                        {requirement.unverified && <p className={LOCATION_P}>未在招标原文或预设条款中核实</p>}
                      </div>
                    ))}
                  </div>
                )}
                {issue.explanation && <p className={RULE_TITLE}>问题说明：{issue.explanation}</p>}
                {issue.hint && <p>修改建议：{issue.hint}</p>}
                {issue.occurrences.length > 0 && (
                  <div>
                    <h4 className={LOCATION_HEADING}>出现位置（{issue.occurrences.length}）</h4>
                    {issue.occurrences.slice(0, 50).map((occurrence, index) => (
                      <div className={LOCATION} key={`${occurrence.where}-${index}`}>
                        <strong className="text-ink">{occurrence.where}</strong>
                        <blockquote className="mt-[5px] whitespace-pre-wrap break-words leading-[1.6] text-ink-secondary">{occurrence.text || '（无原文摘录）'}</blockquote>
                        {occurrence.notes.map((note, noteIndex) => <p key={noteIndex} className={LOCATION_P}>{note}</p>)}
                      </div>
                    ))}
                    {issue.more > 0 && <p className="mt-1.5 text-xs text-ink-muted">另有 {issue.more} 处同类问题未逐一列出。</p>}
                  </div>
                )}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

function ClauseList({ clauses }: { clauses: BlindCheckClause[] }) {
  if (!clauses.length) return null;
  const labels: Record<string, string> = { pass: '符合', fail: '不符合', unknown: '无法判断' };
  const counts = { pass: 0, fail: 0, unknown: 0 };
  for (const clause of clauses) if (clause.status in counts) counts[clause.status] += 1;
  const hasOpen = clauses.some((clause) => clause.status !== 'pass');
  return (
    <details className="rounded-lg border border-line bg-surface" open={hasOpen}>
      <summary className="cursor-pointer px-3.5 py-3 text-[13px] font-semibold">招标条款对照（{clauses.length} 条：符合 {counts.pass} / 不符合 {counts.fail} / 无法判断 {counts.unknown}）</summary>
      <div className="grid gap-2 px-3.5 pb-3.5">
        {clauses.map((clause) => (
          <article className={`rounded-[10px] border px-3 py-2.5 ${CLAUSE_SURFACE[clause.status]}`} key={clause.id}>
            <div className="flex items-start gap-2.5">
              <Badge tone={CLAUSE_TONE[clause.status]} className="flex-none">{labels[clause.status] || clause.status}</Badge>
              <strong className="text-[13px] leading-[1.5]">{clause.requirement}</strong>
            </div>
            {clause.basis && <blockquote className="mt-2 border-l-2 border-line pl-2.5 text-xs leading-[1.6] text-ink-secondary">{clause.basis}</blockquote>}
            {clause.explanation && <p className="mt-1.5 text-xs leading-[1.6]">{clause.explanation}</p>}
            {clause.basisUnverified && <p className="mt-1.5 text-xs leading-[1.6]">依据未在招标原文中核实</p>}
            {clause.issues && clause.issues.length > 0 && <p className="mt-1.5 text-xs leading-[1.6] text-ink-secondary">关联问题：{clause.issues.join('、')}</p>}
          </article>
        ))}
      </div>
    </details>
  );
}

function summarizeIssues(issues: BlindCheckIssue[]): { high: number; medium: number; low: number; total: number } {
  const summary = { high: 0, medium: 0, low: 0, total: 0 };
  for (const issue of issues) {
    summary[issue.severity] += issue.count;
    summary.total += issue.count;
  }
  return summary;
}

function FixItemList({ items }: { items: BlindCheckFixItem[] }) {
  const [filter, setFilter] = useState<'all' | 'pending' | 'fixed'>('all');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const counts = useMemo(() => ({
    all: items.reduce((sum, item) => sum + item.count, 0),
    pending: items.reduce((sum, item) => sum + item.pending, 0),
    fixed: items.reduce((sum, item) => sum + item.fixed, 0),
  }), [items]);
  const severityOrder = ['high', 'medium', 'low'];
  const ordered = useMemo(() => [...items].sort((left, right) =>
    Number(right.pending > 0) - Number(left.pending > 0)
    || severityOrder.indexOf(left.severity) - severityOrder.indexOf(right.severity)), [items]);
  const visible = filter === 'all' ? ordered : ordered.filter((item) => item[filter] > 0);
  const editLabels: Record<string, string> = { replace: '替换文字', delete_paragraph: '删除段落', clear_image_alt: '清除图片替代文字' };
  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  if (!items.length) return <div className={EMPTY_BOX}>本次修复范围内没有需要处理的问题。</div>;
  return (
    <div className="grid gap-2.5">
      <Tabs
        items={([
          { id: 'all', label: '全部' },
          { id: 'pending', label: '待人工处理' },
          { id: 'fixed', label: '已修复' },
        ] as const).filter((option) => option.id === 'all' || counts[option.id] > 0).map((option) => ({
          id: option.id,
          label: (
            <>
              {option.label}
              <span className="ml-[5px] rounded-full bg-surface-subtle px-1.5 py-px text-[11px] font-normal tabular-nums">{counts[option.id]} 处</span>
            </>
          ),
        }))}
        value={filter}
        onChange={setFilter}
        className="border-b-0"
        ariaLabel="按处理结果筛选"
      />
      {visible.length === 0 && <div className={EMPTY_BOX}>该筛选下没有问题。</div>}
      <div className={GROUP_LIST}>
        {visible.map((item) => {
          const open = expanded.has(item.id);
          return (
            <article className={`overflow-hidden rounded-lg border bg-surface ${item.pending ? 'border-line' : 'border-[var(--status-success)]/20'}`} key={item.id}>
              <button type="button" className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-3 text-left text-ink hover:bg-surface-subtle" onClick={() => toggle(item.id)} aria-expanded={open}>
                <span className="w-3.5 flex-none text-xs text-ink-muted" aria-hidden="true">{open ? '▾' : '▸'}</span>
                <Badge tone={SEVERITY_TONE[item.severity]} className="flex-none">{SEVERITY_LABELS[item.severity] || item.severity}</Badge>
                <strong className="flex-[1_1_auto] overflow-hidden text-ellipsis whitespace-nowrap text-sm" title={item.message}>{item.message}</strong>
                {item.isNew && <Badge tone="neutral" className="flex-none">修复后新出现</Badge>}
                <span className="inline-flex flex-none flex-wrap gap-1.5">
                  {item.fixed > 0 && <Badge tone="success">已修复 {item.fixed} 处</Badge>}
                  {item.pending > 0 && <Badge tone="danger">待人工 {item.pending} 处</Badge>}
                </span>
                <span className="flex-none text-xs tabular-nums text-ink-secondary">共 {item.count} 处</span>
              </button>
              {open && (
                <div className={GROUP_DETAIL}>
                  {item.pending > 0 && <p className={RULE_TITLE}>未修复原因：{item.reason || '自动修复无法处理'}</p>}
                  {item.pending > 0 && item.suggestion && <p>人工处理：{item.suggestion}</p>}
                  {!item.pending && item.edits.length === 0 && <p className={RULE_TITLE}>复查已确认这些问题不再出现。</p>}
                  {item.pendingOccurrences.length > 0 && (
                    <div>
                      <h4 className={LOCATION_HEADING}>仍存在的位置（{item.pendingOccurrences.length}）</h4>
                      {item.pendingOccurrences.map((occurrence, index) => (
                        <div className={LOCATION} key={`${occurrence.where}-${index}`}>
                          <strong className="text-ink">{occurrence.where}</strong>
                          <blockquote className="mt-[5px] whitespace-pre-wrap break-words leading-[1.6] text-ink-secondary">{occurrence.text || '（无原文摘录）'}</blockquote>
                          {occurrence.notes.map((note, noteIndex) => <p key={noteIndex} className={LOCATION_P}>{note}</p>)}
                        </div>
                      ))}
                    </div>
                  )}
                  {item.edits.length > 0 && (
                    <div>
                      <h4 className={LOCATION_HEADING}>修改内容（{item.edits.length}）</h4>
                      {item.edits.map((edit, index) => (
                        <div className={LOCATION} key={`${edit.target}-${index}`}>
                          <strong className="text-ink">{edit.target}</strong>
                          <p className={LOCATION_P}>{editLabels[edit.op] || edit.op}</p>
                          {edit.before && <del className="text-[var(--status-danger)] line-through">{edit.before}</del>}
                          {edit.op === 'replace' && <ins className="ml-1.5 text-[var(--status-success)] no-underline">{edit.after || '（删除）'}</ins>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

export default function BlindCheckPage() {
  const { showToast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const { activeProjectId, resolved } = useProject();
  const [state, setState] = useState<BlindCheckWebState>(EMPTY_STATE);
  const [presets, setPresets] = useState<BlindCheckPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [localBusy, setLocalBusy] = useState<'upload' | 'check' | 'review' | 'fix' | 'download' | 'preset' | 'name' | 'extract' | 'credential' | null>(null);
  const [cancelingField, setCancelingField] = useState<BlindCheckTaskField | null>(null);
  const [presetTab, setPresetTab] = useState<BlindCheckPresetTab>('page');
  const [resultTab, setResultTab] = useState<BlindCheckResultTab>('all');
  const [step, setStep] = useState<BlindCheckStep>('upload');
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [sourceDialogOpen, setSourceDialogOpen] = useState(false);
  const [tenderSources, setTenderSources] = useState<BlindCheckTenderSources | null>(null);
  const [tenderSourcesLoading, setTenderSourcesLoading] = useState(false);
  const [credentialWords, setCredentialWords] = useState<BlindCheckCredentialWord[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tenderFileInputRef = useRef<HTMLInputElement | null>(null);
  const runningTask = TASK_ITEMS.find((item) => state[item.field]?.status === 'running');
  const runningTaskId = runningTask ? state[runningTask.field]?.task_id : undefined;
  const busy = localBusy ?? runningTask?.busy ?? null;

  const activePreset = presets.find((preset) => preset.id === state.presetId) || presets[0];
  const editable = Boolean(activePreset && !activePreset.builtin);
  const reviewReady = state.review?.status === 'success'
    && state.review.inputSignature === state.currentSignature
    && Boolean(state.review.review);

  const applyState = useCallback((next: BlindCheckWebState) => {
    setState(next);
    setStep(next.step);
    setPresetTab(next.presetTab);
    setResultTab(next.resultTab);
  }, []);

  const reload = useCallback(async () => {
    if (activeProjectId == null) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [nextState, list, words] = await Promise.all([
        blindCheckApi.loadState(),
        blindCheckApi.listPresets(),
        blindCheckApi.credentialWords(),
      ]);
      applyState(nextState);
      setPresets(list);
      setCredentialWords(words);
      const preset = list.find((item) => item.id === nextState.presetId) || list[0];
      setPresetNameDraft(preset?.name || '');
    } catch (error) {
      showToast(errorMessage(error, '读取暗标检查状态失败'), 'error');
    } finally {
      setLoading(false);
    }
  }, [activeProjectId, applyState, showToast]);

  useEffect(() => {
    if (!resolved) return;
    void reload();
  }, [reload, resolved]);

  useEffect(() => {
    if (activeProjectId == null) return;
    const finishTask = async (field: BlindCheckTaskField, task: BlindCheckTaskState) => {
      setCancelingField(null);
      try {
        const [next, list] = await Promise.all([
          blindCheckApi.loadState(),
          field === 'extractionTask' ? blindCheckApi.listPresets() : Promise.resolve([]),
        ]);
        applyState(next);
        const label = TASK_ITEMS.find((item) => item.field === field)?.label || '任务';
        if (task.status === 'error') {
          showToast(task.error || `${label}失败`, 'error');
          return;
        }
        if (field === 'extractionTask') {
          setPresets(list);
          const preset = list.find((item) => item.id === next.presetId) || list[0];
          setPresetNameDraft(preset?.name || '');
          setPresetTab('source');
          void blindCheckApi.saveUiState({ presetTab: 'source' }).catch(() => undefined);
          const stats = task.stats;
          const notes: string[] = [];
          if (stats?.fewFields) notes.push(`仅提取到 ${stats.fieldCount ?? 0} 项，请检查是否漏提`);
          if ((stats?.unverified ?? 0) > 0) notes.push(`${stats?.unverified} 项依据待核对`);
          if ((stats?.omissions ?? 0) > 0) notes.push(`${stats?.omissions} 项疑似漏提`);
          showToast(
            notes.length
              ? `已生成预设「${stats?.presetName || preset?.name || '新预设'}」：${notes.join('；')}。请在 AI 提取说明及各页签逐项核对。`
              : `已从招标文件生成预设「${stats?.presetName || preset?.name || '新预设'}」，共提取 ${stats?.fieldCount ?? 0} 项格式要求。`,
            notes.length ? 'info' : 'success',
          );
          return;
        }
        if (field === 'checkTask') {
          const summary = next.result?.summary;
          if (next.result?.status === 'error') {
            showToast(next.result.error || '暗标检查失败', 'error');
            return;
          }
          showToast(
            summary && summary.total
              ? `检查完成：高风险 ${summary.high} 处、中风险 ${summary.medium} 处、低风险 ${summary.low} 处。`
              : '检查完成，未发现问题。',
            summary?.high ? 'info' : 'success',
          );
          return;
        }
        if (field === 'fixTask') {
          if (next.fixResult?.status === 'error') {
            showToast(next.fixResult.error || '暗标自动修复失败', 'error');
            return;
          }
          if (next.fixResult?.agent?.status === 'error') {
            showToast(`程序修复已完成，AI 修复未完成：${next.fixResult.agent.error || '未知原因'}`, 'info');
            return;
          }
          showToast('自动修复完成，已生成修复副本', 'success');
          return;
        }
        if (field === 'reviewTask') {
          if (next.review?.status === 'error') {
            showToast(next.review.error || 'AI 复核失败', 'error');
            return;
          }
          showToast('AI 复核完成', 'success');
        }
      } catch (error) {
        showToast(errorMessage(error, '刷新暗标检查状态失败'), 'error');
      }
    };
    const unsubscribe = sseManager.subscribe('blind-check', (payload) => {
      const event = payload as { field?: BlindCheckTaskField; task?: BlindCheckTaskState };
      if (!event?.field || !event.task || !TASK_ITEMS.some((item) => item.field === event.field)) return;
      setState((current) => ({ ...current, [event.field!]: event.task }));
      if (event.task.status !== 'running') {
        void finishTask(event.field, event.task);
      }
    });
    return unsubscribe;
  }, [activeProjectId, applyState, showToast]);

  useEffect(() => {
    if (activeProjectId == null || !runningTask) return undefined;
    const field = runningTask.field;
    let active = true;
    let refreshing = false;

    const refreshTask = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const next = await blindCheckApi.loadState();
        if (!active) return;
        const nextTask = next[field];
        if (!nextTask) return;

        setState((current) => {
          const currentTask = current[field];
          if (currentTask?.task_id !== nextTask.task_id) return current;
          const currentUpdatedAt = Date.parse(currentTask.updated_at);
          const nextUpdatedAt = Date.parse(nextTask.updated_at);
          if (Number.isFinite(currentUpdatedAt) && Number.isFinite(nextUpdatedAt) && nextUpdatedAt < currentUpdatedAt) return current;
          return { ...current, [field]: nextTask };
        });
        if (nextTask.status !== 'running' && state[field]?.task_id === nextTask.task_id) {
          void reload();
        }
      } catch {
        // SSE remains the primary channel. A later poll retries the persisted state read.
      } finally {
        refreshing = false;
      }
    };

    void refreshTask();
    const timer = window.setInterval(() => { void refreshTask(); }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeProjectId, reload, runningTask?.field, runningTaskId]);

  useEffect(() => {
    if (activePreset) setPresetNameDraft(activePreset.name);
  }, [activePreset?.id, activePreset?.name]);

  useEffect(() => {
    if (!sourceDialogOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && busy === null) setSourceDialogOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [sourceDialogOpen, busy]);

  const changeStep = (next: BlindCheckStep) => {
    setStep(next);
    void blindCheckApi.saveUiState({ step: next }).then(setState).catch(() => undefined);
  };

  const changePresetTab = (next: BlindCheckPresetTab) => {
    setPresetTab(next);
    void blindCheckApi.saveUiState({ presetTab: next }).catch(() => undefined);
  };

  const changeResultTab = (next: BlindCheckResultTab) => {
    setResultTab(next);
    void blindCheckApi.saveUiState({ resultTab: next }).catch(() => undefined);
  };

  const handleFileChosen = async (file: File | null) => {
    if (!file) return;
    setLocalBusy('upload');
    try {
      const next = await blindCheckApi.importFile(file);
      applyState(next);
      showToast('已选择待检文档', 'success');
    } catch (error) {
      showToast(errorMessage(error, '选择待检文档失败'), 'error');
    } finally {
      setLocalBusy(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeFile = async () => {
    setLocalBusy('upload');
    try {
      applyState(await blindCheckApi.removeFile());
      showToast('已移除待检文档', 'success');
    } catch (error) {
      showToast(errorMessage(error, '移除待检文档失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const resetAll = async () => {
    setLocalBusy('upload');
    try {
      applyState(await blindCheckApi.clear());
      showToast('已重置暗标检查', 'success');
    } catch (error) {
      showToast(errorMessage(error, '重置暗标检查失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const selectPreset = async (presetId: string) => {
    setLocalBusy('preset');
    try {
      applyState(await blindCheckApi.selectPreset(presetId));
    } catch (error) {
      showToast(errorMessage(error, '选择预设失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const copyPreset = async () => {
    if (!activePreset) return;
    setLocalBusy('preset');
    try {
      const { preset, state: next } = await blindCheckApi.createPreset({ basePresetId: activePreset.id });
      const list = await blindCheckApi.listPresets();
      setPresets(list);
      applyState(next);
      setPresetNameDraft(preset.name);
      showToast(`已创建我的预设「${preset.name}」`, 'success');
    } catch (error) {
      showToast(errorMessage(error, '创建预设失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const toggleCredentialWords = async (enabled: boolean) => {
    setLocalBusy('credential');
    try {
      applyState(await blindCheckApi.saveUiState({ useCredentialWords: enabled }));
      setCredentialWords(await blindCheckApi.credentialWords());
      showToast('已保存资信库设置', 'success');
    } catch (error) {
      showToast(errorMessage(error, '保存资信库设置失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const openSourceDialog = async () => {
    if (busy !== null) return;
    setSourceDialogOpen(true);
    setTenderSources(null);
    setTenderSourcesLoading(true);
    try {
      setTenderSources(await blindCheckApi.tenderSources());
    } catch (error) {
      showToast(errorMessage(error, '读取技术方案招标文件失败'), 'error');
      setTenderSources({ technicalPlan: { available: false, fileName: '' } });
    } finally {
      setTenderSourcesLoading(false);
    }
  };

  const closeSourceDialog = () => {
    if (busy === null) setSourceDialogOpen(false);
  };

  const extractPreset = async (source: 'technical-plan' | 'file', file?: File) => {
    if (busy !== null) return;
    if (source === 'file' && !file) return;
    setSourceDialogOpen(false);
    setLocalBusy('extract');
    try {
      const { task } = source === 'file' && file
        ? await blindCheckApi.extractPresetFile(file)
        : await blindCheckApi.extractPreset();
      setState((current) => ({ ...current, extractionTask: task }));
      showToast('AI 预设提取任务已在后台启动', 'success');
    } catch (error) {
      showToast(errorMessage(error, '从招标文件提取格式要求失败'), 'error');
    } finally {
      setLocalBusy(null);
      if (tenderFileInputRef.current) tenderFileInputRef.current.value = '';
    }
  };

  const handleTenderFileChosen = async (file: File | null) => {
    if (!file) return;
    await extractPreset('file', file);
  };

  const savePresetName = async () => {
    if (!editable || !activePreset) return;
    const name = presetNameDraft.trim();
    if (!name || name === activePreset.name) return;
    setLocalBusy('name');
    try {
      const next = await blindCheckApi.updatePreset(activePreset.id, { name });
      setPresets(await blindCheckApi.listPresets());
      setState(next);
    } catch (error) {
      showToast(errorMessage(error, '保存预设名称失败'), 'error');
      setPresetNameDraft(activePreset.name);
    } finally {
      setLocalBusy(null);
    }
  };

  const deletePreset = async () => {
    if (!editable || !activePreset) return;
    if (!(await confirm({
      title: '删除预设',
      description: `删除预设「${activePreset.name}」？`,
      confirmText: '删除',
      danger: true,
    }))) return;
    setLocalBusy('preset');
    try {
      const next = await blindCheckApi.deletePreset(activePreset.id);
      setPresets(await blindCheckApi.listPresets());
      applyState(next);
      showToast('已删除预设', 'success');
    } catch (error) {
      showToast(errorMessage(error, '删除预设失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const commitProfileField = async (field: PresetField, value: unknown) => {
    if (!editable || !activePreset) return;
    const profile = writeProfileValue(activePreset.profile, field.path, value);
    setPresets((current) => current.map((preset) => (preset.id === activePreset.id ? { ...preset, profile } : preset)));
    setLocalBusy('preset');
    try {
      const next = await blindCheckApi.updatePreset(activePreset.id, { profile });
      setState(next);
    } catch (error) {
      showToast(errorMessage(error, '保存预设失败'), 'error');
      await reload();
    } finally {
      setLocalBusy(null);
    }
  };

  const runCheck = async () => {
    if (!state.file) return;
    setLocalBusy('check');
    try {
      const { task } = await blindCheckApi.runCheck();
      setState((current) => ({ ...current, checkTask: task }));
      setStep('results');
      void blindCheckApi.saveUiState({ step: 'results' }).catch(() => undefined);
      showToast('暗标检查任务已在后台启动', 'success');
    } catch (error) {
      showToast(errorMessage(error, '启动暗标检查失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const runReview = async () => {
    setLocalBusy('review');
    try {
      const { task } = await blindCheckApi.runReview();
      setState((current) => ({ ...current, reviewTask: task }));
      setStep('results');
      void blindCheckApi.saveUiState({ step: 'results' }).catch(() => undefined);
      showToast('AI 复核任务已在后台启动', 'success');
    } catch (error) {
      showToast(errorMessage(error, 'AI 复核失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const toggleFixRule = (ruleId: string, enabled: boolean) => {
    const nextRules = enabled ? [...state.fixRules, ruleId] : state.fixRules.filter((item) => item !== ruleId);
    const unique = Array.from(new Set(nextRules));
    setState((current) => ({ ...current, fixRules: unique }));
    void blindCheckApi.saveUiState({ fixRules: unique }).then((next) => setState((current) => ({ ...current, fixRules: next.fixRules }))).catch((error) => {
      showToast(errorMessage(error, '保存修复项失败'), 'error');
      void reload();
    });
  };

  const toggleAiFix = (enabled: boolean) => {
    const nextEnabled = enabled && reviewReady;
    setState((current) => ({ ...current, fixAiEnabled: nextEnabled }));
    void blindCheckApi.saveUiState({ fixAiEnabled: nextEnabled })
      .then((next) => setState((current) => ({ ...current, fixAiEnabled: next.fixAiEnabled })))
      .catch((error) => {
        showToast(errorMessage(error, '保存修复方式失败'), 'error');
        void reload();
      });
  };

  const runFix = async () => {
    const ai = state.fixAiEnabled && reviewReady;
    if (!state.file || (state.fixRules.length === 0 && !ai)) return;
    setLocalBusy('fix');
    try {
      const { task } = await blindCheckApi.runFix({ fixRules: state.fixRules, ai });
      setState((current) => ({ ...current, fixTask: task }));
      setStep('fix');
      void blindCheckApi.saveUiState({ step: 'fix' }).catch(() => undefined);
      showToast('暗标自动修复任务已在后台启动', 'success');
    } catch (error) {
      showToast(errorMessage(error, '启动暗标自动修复失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const cancelTask = async (field: BlindCheckTaskField) => {
    if (cancelingField) return;
    setCancelingField(field);
    try {
      const result = await blindCheckApi.cancelTask(field);
      if (!result.cancelled.length) setCancelingField(null);
      showToast(
        result.cancelled.length ? '已请求取消任务，等待服务端停止' : result.message || '没有正在运行的任务',
        'info',
      );
    } catch (error) {
      setCancelingField(null);
      showToast(errorMessage(error, '取消任务失败'), 'error');
    }
  };

  const downloadFixed = async () => {
    setLocalBusy('download');
    try {
      const { blob, fileName } = await blindCheckApi.downloadFixedDocument();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      showToast('修复副本已开始下载', 'success');
    } catch (error) {
      showToast(errorMessage(error, '下载修复副本失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const result = state.result;
  const fixResult = state.fixResult;
  const groups = result.groups || [];
  const fixGroupsRemaining = fixResult.groups || [];
  const review = state.review;
  const reviewValid = reviewReady;
  const aiFixActive = state.fixAiEnabled && reviewValid;
  const aiReview = reviewValid ? review?.review : null;
  const finalIssues = reviewValid ? state.issues || [] : [];
  const activeSummary = reviewValid ? summarizeIssues(finalIssues) : result.summary;

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    if (reviewValid) {
      for (const issue of finalIssues) counts[issue.category] = (counts[issue.category] || 0) + issue.count;
    } else {
      for (const group of groups) counts[group.category] = (counts[group.category] || 0) + group.count;
    }
    return counts;
  }, [groups, finalIssues, reviewValid]);
  const filteredGroups = resultTab === 'all' ? groups : groups.filter((group) => group.category === resultTab);
  const filteredIssues = resultTab === 'all' ? finalIssues : finalIssues.filter((issue) => issue.category === resultTab);

  const ruleCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const issue of state.issues || []) {
      if (issue.kind !== 'rule' || !issue.ruleId) continue;
      counts[issue.ruleId] = (counts[issue.ruleId] || 0) + issue.count;
    }
    return counts;
  }, [state.issues]);

  const fixRuleCount = state.fixRules.length;
  const checkReady = Boolean(state.file && result.status === 'success' && !state.resultStale);
  const fixEditable = checkReady && busy !== 'fix';
  const visiblePresetTabs = presetTabs.filter((tab) => tab.id !== 'source' || activePreset?.source);
  const shownPresetTab = presetTab === 'source' && !activePreset?.source ? 'page' : presetTab;

  if (!resolved) return <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto px-1 pb-10 text-ink"><div className={EMPTY_BOX}>正在加载项目…</div></div>;
  if (activeProjectId == null) return <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto px-1 pb-10 text-ink"><div className={EMPTY_BOX}>请先在仪表盘创建或选择项目。</div></div>;

  return (
    <div className={pageShell}>
      <datalist id="blind-check-font-list">
        {['宋体', '黑体', '楷体', '仿宋', '仿宋_GB2312', '微软雅黑', '方正小标宋简体', 'Times New Roman', 'Arial', 'Calibri', '仿宋简体'].map((font) => <option value={font} key={font} />)}
      </datalist>
      <PageHeader
        title="暗标检查"
        subtitle="按格式预设检查版式、页面、字体、标点与身份信息；检查与修复都在副本上进行，不修改原文件。"
        actions={<Button variant="outline" onClick={() => void resetAll()} disabled={busy !== null}>重置检查</Button>}
      />
      {activeSummary ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-4 py-2.5 text-xs tabular-nums text-ink-secondary">
          <span className="font-medium text-ink">风险概览</span>
          <Badge tone="danger">高风险 {activeSummary.high}</Badge>
          <Badge tone="warning">中风险 {activeSummary.medium}</Badge>
          <Badge tone="info">低风险 {activeSummary.low}</Badge>
          <Badge tone="neutral">合计 {activeSummary.total}</Badge>
        </div>
      ) : null}

      <nav className="grid grid-cols-4 gap-2.5 max-[900px]:grid-cols-2" aria-label="暗标检查步骤">
        {STEPS.map((item, index) => (
          <button
            type="button"
            key={item.id}
            className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3.5 py-3 text-left transition-colors duration-150 enabled:hover:border-brand disabled:cursor-not-allowed disabled:opacity-[0.48] ${step === item.id ? 'border-brand/40 bg-brand-subtle text-ink' : 'border-line bg-surface text-ink-secondary'}`}
            onClick={() => changeStep(item.id)}
            disabled={!state.file && item.id !== 'upload' && item.id !== 'preset'}
          >
            <em className="grid h-8 w-8 flex-none place-items-center rounded-[10px] border border-line bg-surface text-xs font-extrabold not-italic text-brand">{String(index + 1).padStart(2, '0')}</em>
            <span className="grid min-w-0 gap-0.5">
              <strong className="text-sm">{item.label}</strong>
              <small className="overflow-hidden text-ellipsis whitespace-nowrap text-xs text-ink-muted">{item.hint}</small>
            </span>
          </button>
        ))}
      </nav>

      {loading ? <div className={EMPTY_BOX}>正在读取暗标检查状态…</div> : null}

      <TaskProgressPanel state={state} cancelingField={cancelingField} onCancel={(field) => void cancelTask(field)} />

      {step === 'upload' && !loading && (
        <Card className={PANEL}>
          <div className={PANEL_HEAD}>
            <div><span className={SECTION_KICKER}>STEP 01</span><h2 className="mt-1.5 text-[22px] tracking-[-0.02em]">选择待检查的标书</h2></div>
            <p className={PANEL_HEAD_P}>仅支持 .docx；.doc / .wps 请先另存为 .docx。检查与修复都在工作区副本上进行。</p>
          </div>
          <div className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-4 rounded-lg border border-dashed border-brand/35 bg-surface px-[22px] py-5 max-[900px]:grid-cols-1">
            <div className="grid h-16 w-16 place-items-center rounded-lg bg-brand-subtle text-xs font-extrabold text-brand">DOCX</div>
            <div>
              <strong className="block overflow-hidden text-ellipsis whitespace-nowrap text-base">{state.file ? state.file.fileName : '尚未选择文件'}</strong>
              <p className="mt-1 text-[13px] text-ink-secondary">{state.file ? `${formatFileSize(state.file.size)} · 导入时间 ${new Date(state.file.importedAt).toLocaleString('zh-CN', { hour12: false })}` : '选择一份需要检查的投标文件（.docx）'}</p>
            </div>
            <div className={ACTION_ROW}>
              <input
                ref={fileInputRef}
                type="file"
                accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="hidden"
                onChange={(event) => void handleFileChosen(event.target.files?.[0] || null)}
              />
              <Button onClick={() => fileInputRef.current?.click()} disabled={busy !== null}>
                {busy === 'upload' ? '上传中…' : state.file ? '更换文件' : '选择文件'}
              </Button>
              {state.file && (
                <Button variant="secondary" onClick={() => void removeFile()} disabled={busy !== null}>移除文件</Button>
              )}
            </div>
          </div>
          <ul className="m-0 rounded-lg bg-surface-subtle py-3.5 pl-9 pr-[18px] text-[13px] leading-[1.8] text-ink-secondary">
            <li>格式预设决定检查项；内置预设只读，可复制为“我的预设”后修改。</li>
            <li>程序检查按 C# 暗标规则引擎逐段核对；检查结果会列出每组问题的样例/位置。</li>
            <li>AI 复核、AI 预设提取与 AI 文字修复已接入 Web 版；使用前需在模型配置中启用可用的 AI 模型。</li>
          </ul>
          <div className="flex items-center justify-end gap-2.5 pt-1">
            <Button onClick={() => changeStep('preset')} disabled={!state.file || busy !== null}>下一步：格式要求</Button>
          </div>
        </Card>
      )}

      {step === 'preset' && !loading && (
        <Card className={PANEL}>
          <div className={PANEL_HEAD}>
            <div><span className={SECTION_KICKER}>STEP 02</span><h2 className="mt-1.5 text-[22px] tracking-[-0.02em]">格式要求</h2></div>
            <p className={PANEL_HEAD_P}>选择与招标文件要求一致的预设；没有现成预设时，可由 AI 从招标文件生成，或复制“通用”后逐项修改。</p>
          </div>
          <div className="flex flex-wrap items-end gap-3.5 rounded-lg border border-line bg-surface-subtle px-4 py-3.5">
            <label className="grid min-w-[220px] flex-[1_1_220px] gap-[5px]">
              <span className="text-xs font-semibold text-ink-secondary">当前预设</span>
              <Select value={state.presetId} onChange={(event) => void selectPreset(event.target.value)} disabled={busy !== null}>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>{preset.name}{preset.builtin ? '（内置）' : '（我的）'}</option>
                ))}
              </Select>
            </label>
            {editable && (
              <label className="grid min-w-[220px] flex-[1_1_220px] gap-[5px]">
                <span className="text-xs font-semibold text-ink-secondary">预设名称</span>
                <Input
                  value={presetNameDraft}
                  maxLength={30}
                  disabled={busy !== null}
                  onChange={(event) => setPresetNameDraft(event.target.value)}
                  onBlur={() => void savePresetName()}
                  onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
                />
              </label>
            )}
            <div className={ACTION_ROW}>
              <Button variant="secondary" onClick={() => void copyPreset()} disabled={busy !== null}>复制为我的预设</Button>
              {editable && <Button variant="outline" className="text-[var(--status-danger)]" onClick={() => void deletePreset()} disabled={busy !== null}>删除预设</Button>}
              <Button onClick={() => void openSourceDialog()} disabled={busy !== null}>
                {busy === 'extract' ? '提取中…' : '从招标文件生成'}
              </Button>
            </div>
          </div>
          {activePreset && (
            <div className="flex flex-wrap items-center gap-2.5 text-[13px] text-ink-secondary">
              <strong className="text-[15px] text-ink">{activePreset.name}</strong>
              <span>{activePreset.description}</span>
              {!editable && <Badge tone="brand">内置预设只读；复制后可编辑</Badge>}
              {editable && busy === 'preset' && <Badge tone="brand">正在保存…</Badge>}
            </div>
          )}
          {busy === 'extract' && (
            <AlertBanner tone="info" title="正在从招标文件提取格式要求">AI 正在读取招标文件并提取格式要求，通常需要几十秒；请勿关闭或刷新页面。</AlertBanner>
          )}
          <Tabs
            items={visiblePresetTabs.map((tab) => {
              const pending = activePreset ? presetTabPending(tab.id, activePreset.profile, activePreset.source) : 0;
              const summary = activePreset ? presetTabSummary(tab.id, activePreset.profile, activePreset.source) : '';
              return {
                id: tab.id,
                label: (
                  <span className="inline-flex items-center" title={summary}>
                    <span className={pending > 0 && shownPresetTab !== tab.id ? 'text-[var(--status-warning)]' : undefined}>{tab.label}</span>
                    {pending > 0 && <Badge tone="warning" className="ml-1.5">{`待核对 ${pending}`}</Badge>}
                  </span>
                ),
              };
            })}
            value={shownPresetTab}
            onChange={changePresetTab}
            ariaLabel="格式预设分类"
          />
          {shownPresetTab === 'source' && activePreset?.source ? (
            <ExtractionNotice source={activePreset.source} profile={activePreset.profile} />
          ) : (
            <div className="grid gap-3.5">
              {shownPresetTab === 'privacy' && activePreset && (
                <section className="grid gap-2.5 rounded-lg border border-line bg-surface-subtle px-4 py-3.5">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <strong>资信库企业信息</strong>
                  </div>
                  <div className="flex items-center justify-between gap-4 px-0.5 py-1">
                    <div className="grid gap-[3px]">
                      <strong className="text-[13px]">使用资信库企业信息</strong>
                      <small className="text-xs text-ink-secondary">{credentialWords.length ? `将检查 ${credentialWords.length} 项信息` : '资信库尚未填写企业信息'}</small>
                    </div>
                    <label className="inline-flex items-center gap-2 text-[13px] text-ink-secondary">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-brand"
                        checked={state.useCredentialWords}
                        disabled={busy !== null}
                        onChange={(event) => void toggleCredentialWords(event.target.checked)}
                        aria-label="使用资信库企业信息"
                      />
                      <span>{state.useCredentialWords ? '开启' : '关闭'}</span>
                    </label>
                  </div>
                  {state.useCredentialWords && credentialWords.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {credentialWords.map((word) => (
                        <span key={`${word.label}-${word.value}`} className="inline-flex items-center gap-[5px] rounded-full bg-brand-subtle px-2 py-1 text-xs text-ink-secondary" title={word.label}>
                          <em className="font-semibold not-italic text-brand">{word.label}</em>
                          {word.value}
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              )}
              {(presetSections[shownPresetTab] || []).map((section) => (
                <section className="grid gap-2.5 rounded-lg border border-line bg-surface-subtle px-4 py-3.5" key={section.title}>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <strong>{section.title}</strong>
                    {section.description && <small className="text-xs leading-[1.5] text-ink-secondary">{section.description}</small>}
                  </div>
                  <div className="grid gap-0.5">
                    {(section.fields || []).filter((field) => !field.visible || (activePreset ? field.visible(activePreset.profile) : false)).map((field) => (
                      <div className="grid grid-cols-[minmax(0,1fr)_minmax(160px,280px)] items-center gap-[18px] border-t border-line px-1 py-[9px] first:border-t-0 max-[900px]:grid-cols-1 max-[900px]:gap-1.5" key={field.path.join('.')}>
                        <div className="grid min-w-0 gap-0.5">
                          <strong className="text-[13px]">{field.label}</strong>
                          {field.hint && <small className="text-xs leading-[1.5] text-ink-secondary">{field.hint}</small>}
                        </div>
                        {activePreset && (
                          <div className="grid min-w-0 gap-1.5">
                            <FieldEditor
                              field={field}
                              profile={activePreset.profile}
                              disabled={!editable || busy !== null}
                              onCommit={(value) => void commitProfileField(field, value)}
                            />
                            <FieldSource field={field} profile={activePreset.profile} source={activePreset.source} />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
          <div className="flex items-center justify-end gap-2.5 pt-1">
            <Button variant="secondary" onClick={() => changeStep('upload')} disabled={busy !== null}>上一步</Button>
            <Button onClick={() => void runCheck()} disabled={!state.file || busy !== null}>
              {busy === 'check' ? '正在检查，请稍候…' : '开始检查'}
            </Button>
          </div>
          {busy === 'check' && <AlertBanner tone="info">程序检查在服务器端运行，较大文档可能需要几十秒到数分钟；请勿关闭或刷新页面。</AlertBanner>}
        </Card>
      )}

      {step === 'results' && !loading && (
        <Card className={PANEL}>
          <div className={PANEL_HEAD}>
            <div><span className={SECTION_KICKER}>STEP 03</span><h2 className="mt-1.5 text-[22px] tracking-[-0.02em]">检查结果</h2></div>
            <div className={ACTION_ROW}>
              <Button variant="secondary" onClick={() => void runCheck()} disabled={!state.file || busy !== null}>
                {busy === 'check' ? '检查中…' : '重新检查'}
              </Button>
              <Button variant="secondary" onClick={() => void runReview()} disabled={!checkReady || busy !== null}>
                {busy === 'review' ? 'AI 复核中…' : reviewValid ? '重新复核' : 'AI 复核'}
              </Button>
              <Button onClick={() => changeStep('fix')} disabled={!checkReady || busy !== null}>下一步：自动修复</Button>
            </div>
          </div>
          {busy === 'review' && (
            <AlertBanner tone="warning">AI 正在对照招标文件复核，通常需要几分钟，请勿关闭页面。</AlertBanner>
          )}
          {!state.file && <div className={EMPTY_BOX}>请先选择要检查的投标文件。</div>}
          {state.file && result.status === 'idle' && !state.resultStale && (
            <div className={EMPTY_BOX}>
              <strong>还没有检查结果</strong>
              <p className="mt-1.5">当前预设：{activePreset?.name || '-'}。点击「重新检查」运行程序检查。</p>
            </div>
          )}
          {state.resultStale && (
            <AlertBanner tone="warning">文件、格式预设或敏感词已变化，之前的检查结果已失效，请重新检查。</AlertBanner>
          )}
          {result.status === 'error' && !state.resultStale && (
            <AlertBanner tone="danger" title="检查失败">
              <pre className="mt-2 overflow-auto whitespace-pre-wrap text-xs">{result.error || '暗标合规检查失败'}</pre>
            </AlertBanner>
          )}
          {result.status === 'success' && !state.resultStale && (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-ink-secondary">
                <span>预设：{result.presetName || activePreset?.name || '-'}</span>
                {result.stats && <span className="tabular-nums">段落 {result.stats.paragraphs} · 表格 {result.stats.tables} · 图片 {result.stats.images} · 检查项 {result.stats.rulesChecked} · 耗时 {formatDuration(result.stats.durationMs)}</span>}
              </div>
              {review?.status === 'error' && review.inputSignature === state.currentSignature && (
                <AlertBanner tone="danger" title="AI 复核失败">
                  <pre className="mt-2 overflow-auto whitespace-pre-wrap text-xs">{review.error || 'AI 复核失败'}</pre>
                </AlertBanner>
              )}
              {review?.status === 'success' && !reviewValid && (
                <AlertBanner tone="warning">之前的 AI 复核结果已失效，请重新复核。</AlertBanner>
              )}
              <SummaryCards summary={activeSummary} />
              {reviewValid && aiReview && (
                <>
                  <section className="grid gap-2 rounded-lg border border-brand/20 bg-brand-subtle px-4 py-3.5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                      <strong className="text-sm">AI 复核结论</strong>
                      <span className="text-xs tabular-nums text-ink-secondary">
                        条款 {aiReview.clauses.length} 条 · 候选判定 {Object.keys(aiReview.verdicts || {}).length} 项 · AI 补充问题 {aiReview.issues.length} 项
                      </span>
                    </div>
                    <p className="m-0 whitespace-pre-wrap text-[13px] leading-[1.6] text-ink-secondary">{aiReview.summary}</p>
                    {!aiReview.hasTender && (
                      <AlertBanner tone="warning">未找到招标文件正文，本次复核只依据格式预设与程序检查结果。</AlertBanner>
                    )}
                  </section>
                  <ClauseList clauses={aiReview.clauses} />
                </>
              )}
              {result.ruleErrors && result.ruleErrors.length > 0 && (
                <AlertBanner tone="warning" title="部分规则执行失败">
                  <ul>{result.ruleErrors.map((message, index) => <li key={index}>{message}</li>)}</ul>
                </AlertBanner>
              )}
              <Tabs
                items={RESULT_TABS.map((tab) => ({
                  id: tab.id,
                  label: tab.label,
                  count: tab.id === 'all'
                    ? (reviewValid ? finalIssues.reduce((sum, issue) => sum + issue.count, 0) : groups.reduce((sum, group) => sum + group.count, 0))
                    : categoryCounts[tab.id] || 0,
                })).filter((tab) => tab.id === 'all' || tab.count > 0)}
                value={resultTab}
                onChange={changeResultTab}
                ariaLabel="问题分类"
              />
              {reviewValid && aiReview ? (
                <IssueList issues={filteredIssues} emptyText={activeSummary?.total ? '该分类没有问题。' : '未发现问题。'} />
              ) : (
                <FindingGroupList groups={filteredGroups} emptyText={result.summary?.total ? '该分类没有问题。' : '未发现问题。'} />
              )}
            </>
          )}
        </Card>
      )}

      {step === 'fix' && !loading && (
        <Card className={PANEL}>
          <div className={PANEL_HEAD}>
            <div><span className={SECTION_KICKER}>STEP 04</span><h2 className="mt-1.5 text-[22px] tracking-[-0.02em]">自动修复</h2></div>
            <p className={PANEL_HEAD_P}>修复在副本上进行，原文件不改动；未勾选的规则不会修改。</p>
          </div>
          {!state.file && <div className={EMPTY_BOX}>请先选择文件并完成检查。</div>}
          {state.file && !checkReady && (
            <AlertBanner tone="warning">请先在「检查结果」完成当前文件与预设的检查；检查条件变化后需重新检查才能修复。</AlertBanner>
          )}
          {state.file && (
            <>
              <section className="grid gap-2.5 rounded-lg border border-line bg-surface-subtle px-4 py-3.5">
                <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                  <strong className="text-sm">修复方式</strong>
                  <small className="flex-[1_1_420px] text-xs leading-[1.6] text-ink-secondary">
                    {reviewValid
                      ? 'AI 修复会在程序修复后继续处理文字级问题（替换文字、删除段落、清除图片替代文字），并按复查结果逐条对账。'
                      : '需先在检查结果完成当前文件与预设的 AI 复核，才能选择 AI 修复。'}
                  </small>
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-2" role="radiogroup" aria-label="修复方式">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px]">
                    <input type="radio" className="accent-brand" name="blind-check-fix-mode" checked={!aiFixActive} onChange={() => toggleAiFix(false)} disabled={!fixEditable || busy !== null} />
                    仅程序修复
                  </label>
                  <label className={`inline-flex items-center gap-1.5 text-[13px] ${!reviewValid ? 'cursor-not-allowed text-ink-muted' : 'cursor-pointer'}`}>
                    <input type="radio" className="accent-brand" name="blind-check-fix-mode" checked={aiFixActive} onChange={() => toggleAiFix(true)} disabled={!fixEditable || busy !== null || !reviewValid} />
                    程序修复 + AI 修复
                  </label>
                </div>
              </section>
              <section className="grid gap-2.5 rounded-lg border border-line bg-surface-subtle px-4 py-3.5">
                <div className="flex flex-wrap items-baseline gap-2">
                  <strong>修复项</strong>
                  <small className="text-xs leading-[1.5] text-ink-secondary">已开启 {fixRuleCount} 项；显示最终问题清单中对应规则的处数，未勾选的可修复项不会改动。</small>
                </div>
                <div className="grid gap-3">
                  {fixGroups.map((group) => (
                    <div className="grid gap-0.5 rounded-lg border border-line bg-surface-subtle px-3.5 py-3" key={group.id}>
                      <div className="grid gap-0.5 pb-1.5">
                        <strong>{group.title}</strong>
                        <small className="text-xs text-ink-secondary">{group.description}</small>
                      </div>
                      {group.items.map((item) => {
                        const count = ruleCounts[item.ruleId] || 0;
                        const checked = state.fixRules.includes(item.ruleId);
                        return (
                          <label className="grid cursor-pointer grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 border-t border-line px-0.5 py-2" key={item.ruleId}>
                            <input type="checkbox" className="h-4 w-4 accent-brand" checked={checked} onChange={(event) => toggleFixRule(item.ruleId, event.target.checked)} disabled={!fixEditable || busy !== null} />
                            <span className="grid min-w-0 gap-0.5">
                              <strong className="text-[13px]">{item.label}</strong>
                              <small className="text-xs leading-[1.5] text-ink-secondary">{item.hint}</small>
                            </span>
                            <em className={`whitespace-nowrap text-xs not-italic tabular-nums ${count ? 'font-semibold text-[var(--status-danger)]' : 'text-ink-secondary'}`}>{count ? `当前 ${count} 处` : '未发现'}</em>
                          </label>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </section>
              <div className="flex items-center justify-start gap-2.5 pt-1">
                <Button onClick={() => void runFix()} disabled={!checkReady || busy !== null || (state.fixRules.length === 0 && !aiFixActive)}>
                  {busy === 'fix'
                    ? (aiFixActive ? '正在程序修复与 AI 修复，请稍候…' : '正在修复，请稍候…')
                    : fixResult.status === 'success' && !state.fixStale ? '重新修复' : '开始修复'}
                </Button>
                {state.fixedDocumentAvailable && !state.fixStale && (
                  <Button variant="secondary" onClick={() => void downloadFixed()} disabled={busy !== null}>
                    {busy === 'download' ? '下载中…' : '下载修复副本'}
                  </Button>
                )}
              </div>
              {busy === 'fix' && <AlertBanner tone="info">自动修复与修复后复查在服务器端运行{aiFixActive ? '；AI 修复通常需要几分钟' : ''}，请勿关闭页面。</AlertBanner>}
              {fixResult.status === 'error' && !state.fixStale && (
                <AlertBanner tone="danger" title="修复失败（原文件未改动）">
                  <pre className="mt-2 overflow-auto whitespace-pre-wrap text-xs">{fixResult.error || '暗标自动修复失败'}</pre>
                </AlertBanner>
              )}
              {state.fixStale && fixResult.status === 'success' && (
                <AlertBanner tone="warning">文件、格式预设或敏感词已变化，之前的修复结果已失效，请重新检查后再修复。</AlertBanner>
              )}
              {fixResult.status === 'success' && !state.fixStale && (
                <section className="grid gap-3 border-t border-line pt-1.5">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-ink-secondary">
                    <strong>修复结果</strong>
                    <span>修复前（本次范围）→ 修复后待人工处理（含新出现的问题）</span>
                  </div>
                  <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 max-[900px]:grid-cols-1">
                    <SummaryCards summary={fixResult.beforeSummary || null} />
                    <div className="text-xl text-ink-muted max-[900px]:hidden">→</div>
                    <SummaryCards summary={fixResult.afterSummary || null} />
                  </div>
                  {fixResult.fixes && Object.keys(fixResult.fixes).length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {Object.entries(fixResult.fixes).filter(([, count]) => count > 0).map(([ruleId, count]) => (
                        <span key={ruleId} className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--status-success-bg)] px-[9px] py-[5px] text-xs text-ink-secondary">{fixRuleName(ruleId)}<strong className="tabular-nums text-[var(--status-success)]">{count} 处</strong></span>
                      ))}
                    </div>
                  )}
                  {fixResult.validation?.checked && (
                    <p className="m-0 text-xs leading-[1.7] tabular-nums text-ink-secondary">修复副本已通过 Word 结构校验（原错误 {fixResult.validation.originalErrors} → 修复后 {fixResult.validation.fixedErrors}）。</p>
                  )}
                  {fixResult.notes && fixResult.notes.length > 0 && (
                    <ul className="m-0 pl-[18px] text-xs leading-[1.7] text-ink-secondary">{fixResult.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
                  )}
                  {fixResult.agent?.status === 'success' && (
                    <AlertBanner tone="info" title="AI 处理">{fixResult.agent.summary || 'AI 修复已完成，处理结论以复查对账结果为准。'}</AlertBanner>
                  )}
                  {fixResult.agent?.status === 'error' && (
                    <AlertBanner tone="warning" title="AI 修复未完成">{fixResult.agent.error || 'AI 修复失败，程序修复已完成的修改仍然保留。'}</AlertBanner>
                  )}
                  {fixResult.agent?.status === 'skipped' && (
                    <AlertBanner tone="info">AI 修复未执行：{fixResult.agent.reason || '程序修复后没有需要 AI 处理的问题'}</AlertBanner>
                  )}
                  <h3 className="mt-1.5 text-[15px]">本次修复范围内仍需人工处理的问题</h3>
                  {fixResult.items
                    ? <FixItemList items={fixResult.items} />
                    : <FindingGroupList groups={fixGroupsRemaining} emptyText="修复后未发现剩余问题。" />}
                </section>
              )}
            </>
          )}
        </Card>
      )}

      <input
        ref={tenderFileInputRef}
        type="file"
        accept=".pdf,.docx,.doc,.txt,.md,.markdown"
        className="hidden"
        aria-label="选择本地招标文件"
        onChange={(event) => void handleTenderFileChosen(event.target.files?.[0] || null)}
      />

      {sourceDialogOpen && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-ink/45 p-6 backdrop-blur-[1px] max-[900px]:p-4" role="presentation" onMouseDown={closeSourceDialog}>
          <div
            className="grid max-h-[calc(100vh-48px)] w-[min(560px,100%)] gap-4 overflow-auto rounded-lg bg-surface px-6 py-[22px] max-[900px]:p-[18px]"
            role="dialog"
            aria-modal="true"
            aria-labelledby="blind-check-source-title"
            aria-describedby="blind-check-source-description"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div>
              <span className={SECTION_KICKER}>格式预设</span>
              <h3 className="mt-[5px] text-xl tracking-[-0.02em]" id="blind-check-source-title">从招标文件生成预设</h3>
            </div>
            <p className="m-0 text-[13px] leading-[1.65] text-ink-secondary" id="blind-check-source-description">AI 读取招标文件里的排版要求，生成一份新的「我的预设」。请选择招标文件来源：</p>
            <div className="grid gap-2.5">
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-line bg-surface-subtle px-4 py-3.5 text-left text-ink enabled:hover:border-brand enabled:hover:bg-brand-subtle disabled:cursor-not-allowed disabled:opacity-[0.55]"
                disabled={tenderSourcesLoading || !tenderSources?.technicalPlan.available}
                onClick={() => void extractPreset('technical-plan')}
              >
                <span className="grid h-10 w-10 flex-none place-items-center rounded-lg bg-brand-subtle text-[11px] font-extrabold text-brand">技术</span>
                <span className="grid min-w-0 flex-[1_1_auto] gap-[3px]">
                  <strong className="text-sm">使用技术方案中的招标文件</strong>
                  <small className="overflow-hidden text-ellipsis whitespace-nowrap text-xs text-ink-secondary" title={tenderSources?.technicalPlan.fileName || undefined}>
                    {tenderSourcesLoading
                      ? '正在读取技术方案…'
                      : tenderSources?.technicalPlan.available
                        ? tenderSources.technicalPlan.fileName
                        : '技术方案中还没有上传招标文件'}
                  </small>
                </span>
                <span className="flex-none text-[18px] text-ink-secondary" aria-hidden="true">›</span>
              </button>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-line bg-surface-subtle px-4 py-3.5 text-left text-ink enabled:hover:border-brand enabled:hover:bg-brand-subtle disabled:cursor-not-allowed disabled:opacity-[0.55]"
                onClick={() => tenderFileInputRef.current?.click()}
              >
                <span className="grid h-10 w-10 flex-none place-items-center rounded-lg bg-brand-subtle text-[11px] font-extrabold text-brand">本地</span>
                <span className="grid min-w-0 flex-[1_1_auto] gap-[3px]">
                  <strong className="text-sm">选择本地招标文件</strong>
                  <small className="overflow-hidden text-ellipsis whitespace-nowrap text-xs text-ink-secondary">支持 PDF、Word、TXT、Markdown</small>
                </span>
                <span className="flex-none text-[18px] text-ink-secondary" aria-hidden="true">›</span>
              </button>
            </div>
            <div className="flex items-center justify-end gap-2.5">
              <Button variant="secondary" onClick={closeSourceDialog}>取消</Button>
            </div>
          </div>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}

function fixRuleName(ruleId: string): string {
  for (const group of fixGroups) {
    const item = group.items.find((entry) => entry.ruleId === ruleId);
    if (item) return item.label;
  }
  return ruleId;
}
