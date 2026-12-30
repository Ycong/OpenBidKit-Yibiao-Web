import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useProject } from '../../../app/ProjectContext';
import { useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import { Badge, Button, PageHeader } from '../../../shared/ui/primitives';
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

function TaskProgressPanel({ state }: { state: BlindCheckWebState }) {
  const items = TASK_ITEMS
    .map((item) => ({ ...item, task: state[item.field] }))
    .filter((item): item is (typeof TASK_ITEMS)[number] & { task: BlindCheckTaskState } => Boolean(item.task));
  if (!items.length) return null;
  const statusLabel = (task: BlindCheckTaskState) => (task.status === 'running' ? '运行中' : task.status === 'success' ? '已完成' : '失败');
  const ordered = [...items].sort((left, right) => (left.task.status === 'running' ? 0 : 1) - (right.task.status === 'running' ? 0 : 1));
  return (
    <section className="blind-check-task-panel" aria-live="polite">
      <div className="blind-check-task-panel-head">
        <span className="section-kicker">任务进度</span>
        <small>展示最近一次任务日志；页面刷新后会从服务器恢复。</small>
      </div>
      <div className="blind-check-task-list">
        {ordered.map((item) => {
          const task = item.task;
          return (
            <details
              key={item.field}
              className={`blind-check-task is-${task.status}`}
              open={task.status === 'running' ? true : undefined}
            >
              <summary>
                <strong>{item.label}</strong>
                <span className={`blind-check-task-status is-${task.status}`}>{statusLabel(task)}</span>
                <span className="blind-check-task-percent">{task.progress}%</span>
              </summary>
              <div className="blind-check-task-progress" aria-hidden="true">
                <span style={{ width: `${Math.max(0, Math.min(100, task.progress))}%` }} />
              </div>
              <div className="blind-check-task-time">
                开始 {task.started_at ? new Date(task.started_at).toLocaleString('zh-CN', { hour12: false }) : '-'}
                {task.error ? ` · ${task.error}` : ''}
              </div>
              <div className="blind-check-task-logs">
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
    <div className="blind-check-number-control">
      <input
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
      {field.unit && <em>{field.unit}</em>}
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
    <input
      type="text"
      className="blind-check-text-input"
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
    <textarea
      className="blind-check-words-input"
      rows={5}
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
      <label className="blind-check-switch">
        <input type="checkbox" checked={value === true} disabled={disabled} onChange={(event) => onCommit(event.target.checked)} aria-label={field.label} />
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
      <select className="blind-check-select" value={value === null || value === undefined ? '' : String(value)} disabled={disabled} onChange={(event) => onCommit(event.target.value === '' ? null : Number(event.target.value))} aria-label={field.label}>
        <option value="">{field.nullLabel || '不检查'}</option>
        {SIZE_CHOICES.map((choice) => (
          <option key={choice.label} value={choice.value}>{choice.label}</option>
        ))}
      </select>
    );
  }
  if (field.kind === 'select') {
    return (
      <select className="blind-check-select" value={value === null || value === undefined ? '' : String(value)} disabled={disabled} onChange={(event) => onCommit(event.target.value === '' ? null : event.target.value)} aria-label={field.label}>
        {field.nullLabel && <option value="">{field.nullLabel}</option>}
        {(field.options || []).map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  }
  // tristate / bold：null 用空串表示
  const selected = value === null || value === undefined ? '' : value ? 'true' : 'false';
  return (
    <select className="blind-check-select" value={selected} disabled={disabled} onChange={(event) => onCommit(event.target.value === '' ? null : event.target.value === 'true')} aria-label={field.label}>
      <option value="">{field.nullLabel || '不检查'}</option>
      <option value="true">{field.trueLabel || '是'}</option>
      <option value="false">{field.falseLabel || '否'}</option>
    </select>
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
      <small className={`blind-check-evidence${extracted.verified ? '' : ' is-unverified'}`}>
        <em>AI</em>
        {extracted.verified
          ? `依据：「${extracted.evidence}」`
          : extracted.issue
            ? `${extracted.issue}，请重点核对${evidence}`
            : `原文中未找到依据，请重点核对${evidence}`}
      </small>
    );
  }
  if (note.kind === 'related') {
    return <small className="blind-check-evidence is-unverified">{`原文有相关要求但没有对应设置，请核对后设置：「${note.sentence}」`}</small>;
  }
  return <small className="blind-check-evidence is-unspecified">招标文件未要求，不检查</small>;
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
    <section className="blind-check-extraction-notice">
      <div className="blind-check-preset-section-head">
        <strong>AI 提取说明</strong>
        <small>
          {`来源：「${source.tenderName}」${time ? ` · ${time}` : ''}。AI 提取了 ${Object.keys(source.fields).length} 项格式要求，取值和原文依据显示在各页签对应设置下方；未通过核对或疑似漏提的项，所在页签标有“待核对”。`}
          {source.unspecified.length > 0 && '招标文件没写的项已设为不检查，其中字体、字号、对齐等格式项由一致性检查按全文多数给出建议。'}
        </small>
      </div>
      {omissions.length > 0 && (
        <div>
          <strong>原文还提到以下要求，但没有提取到对应设置（可能是 AI 漏提），请核对相关设置：</strong>
          <ul>
            {omissions.map((item) => (
              <li key={item.topic}>
                {`${item.topic}：「${item.sentence}」`}
                <small className="blind-check-manual-related">
                  {`相关设置：${item.fields.map((path) => `${presetFieldLabel(path)}（${presetFieldValueText(profile, path)}）`).join('、')}`}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
      {source.manual.length > 0 && (
        <div>
          <strong>以下要求无法自动检查，请人工核对：</strong>
          <ul>
            {source.manual.map((item, index) => {
              const related = source.manualFields?.[index] || [];
              return (
                <li key={item}>
                  {item}
                  {related.length > 0 && (
                    <small className="blind-check-manual-related">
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
        <p>
          <strong>未能识别、已忽略的提取结果：</strong>
          {source.dropped.join('；')}
        </p>
      )}
      {source.notes && (
        <p>
          <strong>补充说明：</strong>
          {source.notes}
        </p>
      )}
    </section>
  );
}

function SummaryCards({ summary }: { summary?: { high: number; medium: number; low: number; total: number } | null }) {
  if (!summary) return null;
  return (
    <div className="blind-check-summary-cards">
      {(['high', 'medium', 'low'] as const).map((severity) => (
        <article className={`is-${severity}`} key={severity}>
          <span>{SEVERITY_LABELS[severity]}</span>
          <strong>{summary[severity]}<small>处</small></strong>
        </article>
      ))}
      <article className="is-total">
        <span>合计</span>
        <strong>{summary.total}<small>处</small></strong>
      </article>
    </div>
  );
}

function FindingGroupList({ groups, emptyText }: { groups: BlindCheckFindingGroup[]; emptyText: string }) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  if (!groups.length) {
    return <div className="blind-check-empty">{emptyText}</div>;
  }
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return (
    <div className="blind-check-group-list">
      {groups.map((group, index) => {
        const key = group.id || `${group.ruleId}-${index}`;
        const open = expanded.has(key);
        return (
          <article className={`blind-check-group is-${group.severity}${open ? ' is-expanded' : ''}`} key={key}>
            <button type="button" className="blind-check-group-row" onClick={() => toggle(key)} aria-expanded={open}>
              <span className="blind-check-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
              <em className={`blind-check-severity is-${group.severity}`}>{SEVERITY_LABELS[group.severity] || group.severity}</em>
              <strong title={group.message}>{group.message}</strong>
              <span className="blind-check-category-tag">{CATEGORY_LABELS[group.category] || group.category}</span>
              {group.candidate && <em className="blind-check-group-tag">候选</em>}
              <span className="blind-check-group-count">{group.count} 处</span>
            </button>
            {open && (
              <div className="blind-check-group-detail">
                {group.ruleTitle && <p className="blind-check-rule-title">{group.ruleTitle} <code>{group.ruleId}</code></p>}
                {group.items && group.items.length > 0 && (
                  <div className="blind-check-locations">
                    <h4>出现位置（{group.items.length}）</h4>
                    {group.items.slice(0, 50).map((item, itemIndex) => (
                      <div className="blind-check-location" key={`${item.where}-${itemIndex}`}>
                        <strong>{item.where}</strong>
                        <blockquote>{item.text || '（空）'}</blockquote>
                        {item.detail && <p>{item.detail}</p>}
                        {item.locator && <code>{item.locator}</code>}
                      </div>
                    ))}
                    {group.items.length > 50 && <p className="blind-check-more">另有 {group.items.length - 50} 处未展示，完整列表可查看结果文件或修复后重新检查。</p>}
                  </div>
                )}
                {group.samples && group.samples.length > 0 && (
                  <div className="blind-check-locations">
                    <h4>样例（{group.samples.length}）</h4>
                    {group.samples.map((sample, sampleIndex) => (
                      <div className="blind-check-location" key={`${sample.where}-${sampleIndex}`}>
                        <strong>{sample.where}</strong>
                        <blockquote>{sample.text || '（空）'}</blockquote>
                        {sample.detail && <p>{sample.detail}</p>}
                        {sample.origin && <p className="blind-check-origin">来源：{sample.origin}</p>}
                        {sample.hint && <p className="blind-check-hint">修改建议：{sample.hint}</p>}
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
  if (!issues.length) return <div className="blind-check-empty">{emptyText}</div>;
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return (
    <div className="blind-check-group-list">
      {issues.map((issue) => {
        const open = expanded.has(issue.id);
        return (
          <article className={`blind-check-group is-${issue.severity}${open ? ' is-expanded' : ''}`} key={issue.id}>
            <button type="button" className="blind-check-group-row" onClick={() => toggle(issue.id)} aria-expanded={open}>
              <span className="blind-check-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
              <em className={`blind-check-severity is-${issue.severity}`}>{SEVERITY_LABELS[issue.severity] || issue.severity}</em>
              <strong title={issue.message}>{issue.message}</strong>
              {issue.uncertain && <em className="blind-check-group-tag">需人工确认</em>}
              <span className="blind-check-category-tag">{CATEGORY_LABELS[issue.category] || issue.category}</span>
              {issue.kind === 'ai' && <span className="blind-check-category-tag">AI 补充</span>}
              <span className="blind-check-group-count">{issue.count} 处</span>
            </button>
            {open && (
              <div className="blind-check-group-detail">
                {issue.requirements.length > 0 && (
                  <div className="blind-check-locations">
                    <h4>招标要求</h4>
                    {issue.requirements.map((requirement, index) => (
                      <div className="blind-check-location" key={index}>
                        <blockquote>{requirement.text}</blockquote>
                        {requirement.unverified && <p className="blind-check-hint">未在招标原文或预设条款中核实</p>}
                      </div>
                    ))}
                  </div>
                )}
                {issue.explanation && <p className="blind-check-rule-title">问题说明：{issue.explanation}</p>}
                {issue.hint && <p className="blind-check-hint">修改建议：{issue.hint}</p>}
                {issue.occurrences.length > 0 && (
                  <div className="blind-check-locations">
                    <h4>出现位置（{issue.occurrences.length}）</h4>
                    {issue.occurrences.slice(0, 50).map((occurrence, index) => (
                      <div className="blind-check-location" key={`${occurrence.where}-${index}`}>
                        <strong>{occurrence.where}</strong>
                        <blockquote>{occurrence.text || '（无原文摘录）'}</blockquote>
                        {occurrence.notes.map((note, noteIndex) => <p key={noteIndex}>{note}</p>)}
                      </div>
                    ))}
                    {issue.more > 0 && <p className="blind-check-more">另有 {issue.more} 处同类问题未逐一列出。</p>}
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
    <details className="blind-check-clauses" open={hasOpen}>
      <summary>招标条款对照（{clauses.length} 条：符合 {counts.pass} / 不符合 {counts.fail} / 无法判断 {counts.unknown}）</summary>
      <div className="blind-check-clause-list">
        {clauses.map((clause) => (
          <article className={`blind-check-clause is-${clause.status}`} key={clause.id}>
            <div className="blind-check-clause-head">
              <em className={`blind-check-clause-status is-${clause.status}`}>{labels[clause.status] || clause.status}</em>
              <strong>{clause.requirement}</strong>
            </div>
            {clause.basis && <blockquote>{clause.basis}</blockquote>}
            {clause.explanation && <p>{clause.explanation}</p>}
            {clause.basisUnverified && <p className="blind-check-hint">依据未在招标原文中核实</p>}
            {clause.issues && clause.issues.length > 0 && <p className="blind-check-origin">关联问题：{clause.issues.join('、')}</p>}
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
  if (!items.length) return <div className="blind-check-empty">本次修复范围内没有需要处理的问题。</div>;
  return (
    <div className="blind-check-fix-items">
      <nav className="blind-check-result-tabs blind-check-fix-filter" aria-label="按处理结果筛选">
        {([
          { id: 'all', label: '全部' },
          { id: 'pending', label: '待人工处理' },
          { id: 'fixed', label: '已修复' },
        ] as const).filter((option) => option.id === 'all' || counts[option.id] > 0).map((option) => (
          <button type="button" key={option.id} className={filter === option.id ? 'is-active' : ''} onClick={() => setFilter(option.id)}>
            {option.label}<span>{counts[option.id]} 处</span>
          </button>
        ))}
      </nav>
      {visible.length === 0 && <div className="blind-check-empty">该筛选下没有问题。</div>}
      <div className="blind-check-group-list">
        {visible.map((item) => {
          const open = expanded.has(item.id);
          return (
            <article className={`blind-check-group is-${item.severity}${item.pending ? '' : ' is-fix-fixed'}${open ? ' is-expanded' : ''}`} key={item.id}>
              <button type="button" className="blind-check-group-row" onClick={() => toggle(item.id)} aria-expanded={open}>
                <span className="blind-check-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
                <em className={`blind-check-severity is-${item.severity}`}>{SEVERITY_LABELS[item.severity] || item.severity}</em>
                <strong title={item.message}>{item.message}</strong>
                {item.isNew && <em className="blind-check-group-tag">修复后新出现</em>}
                <span className="blind-check-fix-badges">
                  {item.fixed > 0 && <em className="is-fixed">已修复 {item.fixed} 处</em>}
                  {item.pending > 0 && <em className="is-pending">待人工 {item.pending} 处</em>}
                </span>
                <span className="blind-check-group-count">共 {item.count} 处</span>
              </button>
              {open && (
                <div className="blind-check-group-detail">
                  {item.pending > 0 && <p className="blind-check-rule-title">未修复原因：{item.reason || '自动修复无法处理'}</p>}
                  {item.pending > 0 && item.suggestion && <p className="blind-check-hint">人工处理：{item.suggestion}</p>}
                  {!item.pending && item.edits.length === 0 && <p className="blind-check-rule-title">复查已确认这些问题不再出现。</p>}
                  {item.pendingOccurrences.length > 0 && (
                    <div className="blind-check-locations">
                      <h4>仍存在的位置（{item.pendingOccurrences.length}）</h4>
                      {item.pendingOccurrences.map((occurrence, index) => (
                        <div className="blind-check-location" key={`${occurrence.where}-${index}`}>
                          <strong>{occurrence.where}</strong>
                          <blockquote>{occurrence.text || '（无原文摘录）'}</blockquote>
                          {occurrence.notes.map((note, noteIndex) => <p key={noteIndex}>{note}</p>)}
                        </div>
                      ))}
                    </div>
                  )}
                  {item.edits.length > 0 && (
                    <div className="blind-check-locations">
                      <h4>修改内容（{item.edits.length}）</h4>
                      {item.edits.map((edit, index) => (
                        <div className="blind-check-location" key={`${edit.target}-${index}`}>
                          <strong>{edit.target}</strong>
                          <p>{editLabels[edit.op] || edit.op}</p>
                          {edit.before && <del>{edit.before}</del>}
                          {edit.op === 'replace' && <ins>{edit.after || '（删除）'}</ins>}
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
    const unsubscribe = sseManager.subscribe('blind-check', (payload) => {
      const event = payload as { field?: BlindCheckTaskField; task?: BlindCheckTaskState };
      if (!event?.field || !event.task || !TASK_ITEMS.some((item) => item.field === event.field)) return;
      setState((current) => ({ ...current, [event.field!]: event.task }));
      if (event.task.status !== 'running') {
        void blindCheckApi.loadState().then((next) => setState(next)).catch(() => undefined);
      }
    });
    return unsubscribe;
  }, [activeProjectId]);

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
      const result = source === 'file' && file
        ? await blindCheckApi.extractPresetFile(file)
        : await blindCheckApi.extractPreset();
      setPresets((current) => {
        const exists = current.some((preset) => preset.id === result.preset.id);
        return exists ? current.map((preset) => (preset.id === result.preset.id ? result.preset : preset)) : [...current, result.preset];
      });
      applyState(result.state);
      setPresetTab('source');
      setPresetNameDraft(result.preset.name);
      void blindCheckApi.saveUiState({ presetTab: 'source' }).catch(() => undefined);
      const notes: string[] = [];
      if (result.fewFields) notes.push(`仅提取到 ${result.fieldCount} 项，请检查是否漏提`);
      if (result.unverified > 0) notes.push(`${result.unverified} 项依据待核对`);
      if (result.omissions > 0) notes.push(`${result.omissions} 项疑似漏提`);
      if (notes.length) {
        showToast(`已生成预设「${result.preset.name}」：${notes.join('；')}。请在 AI 提取说明及各页签逐项核对。`, 'info');
      } else {
        showToast(`已从招标文件生成预设「${result.preset.name}」，共提取 ${result.fieldCount} 项格式要求。`, 'success');
      }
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
      const next = await blindCheckApi.runCheck();
      applyState(next);
      setStep('results');
      void blindCheckApi.saveUiState({ step: 'results' }).catch(() => undefined);
      if (next.result.status === 'error') {
        showToast(next.result.error || '暗标检查失败', 'error');
      } else {
        const summary = next.result.summary;
        showToast(summary && summary.total ? `检查完成：高风险 ${summary.high} 处、中风险 ${summary.medium} 处、低风险 ${summary.low} 处。` : '检查完成，未发现问题。', summary?.high ? 'info' : 'success');
      }
    } catch (error) {
      showToast(errorMessage(error, '启动暗标检查失败'), 'error');
    } finally {
      setLocalBusy(null);
    }
  };

  const runReview = async () => {
    setLocalBusy('review');
    try {
      const next = await blindCheckApi.runReview();
      applyState(next);
      setStep('results');
      void blindCheckApi.saveUiState({ step: 'results' }).catch(() => undefined);
      if (next.review?.status === 'error') showToast(next.review.error || 'AI 复核失败', 'error');
      else showToast('AI 复核完成', 'success');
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
      const next = await blindCheckApi.runFix({ fixRules: state.fixRules, ai });
      applyState(next);
      setStep('fix');
      void blindCheckApi.saveUiState({ step: 'fix' }).catch(() => undefined);
      if (next.fixResult.status === 'error') showToast(next.fixResult.error || '暗标自动修复失败', 'error');
      else if (next.fixResult.agent?.status === 'error') showToast(`程序修复已完成，AI 修复未完成：${next.fixResult.agent.error || '未知原因'}`, 'info');
      else showToast('自动修复完成，已生成修复副本', 'success');
    } catch (error) {
      showToast(errorMessage(error, '启动暗标自动修复失败'), 'error');
    } finally {
      setLocalBusy(null);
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

  if (!resolved) return <div className="blind-check-page"><div className="blind-check-empty">正在加载项目…</div></div>;
  if (activeProjectId == null) return <div className="blind-check-page"><div className="blind-check-empty">请先在仪表盘创建或选择项目。</div></div>;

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

      <nav className="blind-check-steps" aria-label="暗标检查步骤">
        {STEPS.map((item, index) => (
          <button type="button" key={item.id} className={`blind-check-step${step === item.id ? ' is-active' : ''}`} onClick={() => changeStep(item.id)} disabled={!state.file && item.id !== 'upload' && item.id !== 'preset'}>
            <em>{String(index + 1).padStart(2, '0')}</em>
            <span><strong>{item.label}</strong><small>{item.hint}</small></span>
          </button>
        ))}
      </nav>

      {loading ? <div className="blind-check-empty">正在读取暗标检查状态…</div> : null}

      <TaskProgressPanel state={state} />

      {step === 'upload' && !loading && (
        <section className="blind-check-panel">
          <div className="blind-check-panel-head">
            <div><span className="section-kicker">STEP 01</span><h2>选择待检查的标书</h2></div>
            <p>仅支持 .docx；.doc / .wps 请先另存为 .docx。检查与修复都在工作区副本上进行。</p>
          </div>
          <div className="blind-check-upload-box">
            <div className="blind-check-upload-icon">DOCX</div>
            <div>
              <strong>{state.file ? state.file.fileName : '尚未选择文件'}</strong>
              <p>{state.file ? `${formatFileSize(state.file.size)} · 导入时间 ${new Date(state.file.importedAt).toLocaleString('zh-CN', { hour12: false })}` : '选择一份需要检查的投标文件（.docx）'}</p>
            </div>
            <div className="blind-check-upload-actions">
              <input
                ref={fileInputRef}
                type="file"
                accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                style={{ display: 'none' }}
                onChange={(event) => void handleFileChosen(event.target.files?.[0] || null)}
              />
              <button type="button" className="primary-action" onClick={() => fileInputRef.current?.click()} disabled={busy !== null}>
                {busy === 'upload' ? '上传中…' : state.file ? '更换文件' : '选择文件'}
              </button>
              {state.file && (
                <button type="button" className="blind-check-secondary" onClick={() => void removeFile()} disabled={busy !== null}>移除文件</button>
              )}
            </div>
          </div>
          <ul className="blind-check-guide">
            <li>格式预设决定检查项；内置预设只读，可复制为“我的预设”后修改。</li>
            <li>程序检查按 C# 暗标规则引擎逐段核对；检查结果会列出每组问题的样例/位置。</li>
            <li>AI 复核、AI 预设提取与 AI 文字修复已接入 Web 版；使用前需在模型配置中启用可用的 AI 模型。</li>
          </ul>
          <div className="blind-check-panel-footer">
            <button type="button" className="primary-action" onClick={() => changeStep('preset')} disabled={!state.file || busy !== null}>下一步：格式要求</button>
          </div>
        </section>
      )}

      {step === 'preset' && !loading && (
        <section className="blind-check-panel">
          <div className="blind-check-panel-head">
            <div><span className="section-kicker">STEP 02</span><h2>格式要求</h2></div>
            <p>选择与招标文件要求一致的预设；没有现成预设时，可由 AI 从招标文件生成，或复制“通用”后逐项修改。</p>
          </div>
          <div className="blind-check-preset-toolbar">
            <label className="blind-check-preset-picker">
              <span>当前预设</span>
              <select className="blind-check-select" value={state.presetId} onChange={(event) => void selectPreset(event.target.value)} disabled={busy !== null}>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>{preset.name}{preset.builtin ? '（内置）' : '（我的）'}</option>
                ))}
              </select>
            </label>
            {editable && (
              <label className="blind-check-preset-picker">
                <span>预设名称</span>
                <input
                  className="blind-check-text-input"
                  value={presetNameDraft}
                  maxLength={30}
                  disabled={busy !== null}
                  onChange={(event) => setPresetNameDraft(event.target.value)}
                  onBlur={() => void savePresetName()}
                  onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
                />
              </label>
            )}
            <div className="blind-check-preset-actions">
              <button type="button" className="blind-check-secondary" onClick={() => void copyPreset()} disabled={busy !== null}>复制为我的预设</button>
              {editable && <button type="button" className="blind-check-danger" onClick={() => void deletePreset()} disabled={busy !== null}>删除预设</button>}
              <button type="button" className="primary-action" onClick={() => void openSourceDialog()} disabled={busy !== null}>
                {busy === 'extract' ? '提取中…' : '从招标文件生成'}
              </button>
            </div>
          </div>
          {activePreset && (
            <div className="blind-check-preset-meta">
              <strong>{activePreset.name}</strong>
              <span>{activePreset.description}</span>
              {!editable && <em>内置预设只读；复制后可编辑</em>}
              {editable && busy === 'preset' && <em>正在保存…</em>}
            </div>
          )}
          {busy === 'extract' && (
            <div className="blind-check-notice">
              <strong>正在从招标文件提取格式要求</strong>
              <p>AI 正在读取招标文件并提取格式要求，通常需要几十秒；请勿关闭或刷新页面。</p>
            </div>
          )}
          <nav className="blind-check-preset-tabs" aria-label="格式预设分类">
            {visiblePresetTabs.map((tab) => {
              const pending = activePreset ? presetTabPending(tab.id, activePreset.profile, activePreset.source) : 0;
              const summary = activePreset ? presetTabSummary(tab.id, activePreset.profile, activePreset.source) : '';
              return (
                <button
                  type="button"
                  key={tab.id}
                  className={`${shownPresetTab === tab.id ? 'is-active' : ''}${pending > 0 ? ' has-pending' : ''}`.trim()}
                  title={summary}
                  onClick={() => changePresetTab(tab.id)}
                >
                  {tab.label}
                  {pending > 0 && <span className="blind-check-tab-warning">{`待核对 ${pending}`}</span>}
                </button>
              );
            })}
          </nav>
          {shownPresetTab === 'source' && activePreset?.source ? (
            <ExtractionNotice source={activePreset.source} profile={activePreset.profile} />
          ) : (
            <div className="blind-check-preset-sections">
              {shownPresetTab === 'privacy' && activePreset && (
                <section className="blind-check-preset-section">
                  <div className="blind-check-preset-section-head">
                    <strong>资信库企业信息</strong>
                  </div>
                  <div className="blind-check-credential-row">
                    <div>
                      <strong>使用资信库企业信息</strong>
                      <small>{credentialWords.length ? `将检查 ${credentialWords.length} 项信息` : '资信库尚未填写企业信息'}</small>
                    </div>
                    <label className="blind-check-switch">
                      <input
                        type="checkbox"
                        checked={state.useCredentialWords}
                        disabled={busy !== null}
                        onChange={(event) => void toggleCredentialWords(event.target.checked)}
                        aria-label="使用资信库企业信息"
                      />
                      <span>{state.useCredentialWords ? '开启' : '关闭'}</span>
                    </label>
                  </div>
                  {state.useCredentialWords && credentialWords.length > 0 && (
                    <div className="blind-check-word-chips">
                      {credentialWords.map((word) => (
                        <span key={`${word.label}-${word.value}`} title={word.label}>
                          <em>{word.label}</em>
                          {word.value}
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              )}
              {(presetSections[shownPresetTab] || []).map((section) => (
                <section className="blind-check-preset-section" key={section.title}>
                  <div className="blind-check-preset-section-head">
                    <strong>{section.title}</strong>
                    {section.description && <small>{section.description}</small>}
                  </div>
                  <div className="blind-check-field-list">
                    {(section.fields || []).filter((field) => !field.visible || (activePreset ? field.visible(activePreset.profile) : false)).map((field) => (
                      <div className="blind-check-field-row" key={field.path.join('.')}>
                        <div className="blind-check-field-label">
                          <strong>{field.label}</strong>
                          {field.hint && <small>{field.hint}</small>}
                        </div>
                        {activePreset && (
                          <div className="blind-check-field-control">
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
          <div className="blind-check-panel-footer">
            <button type="button" className="blind-check-secondary" onClick={() => changeStep('upload')} disabled={busy !== null}>上一步</button>
            <button type="button" className="primary-action" onClick={() => void runCheck()} disabled={!state.file || busy !== null}>
              {busy === 'check' ? '正在检查，请稍候…' : '开始检查'}
            </button>
          </div>
          {busy === 'check' && <div className="blind-check-notice">程序检查在服务器端运行，较大文档可能需要几十秒到数分钟；请勿关闭或刷新页面。</div>}
        </section>
      )}

      {step === 'results' && !loading && (
        <section className="blind-check-panel">
          <div className="blind-check-panel-head">
            <div><span className="section-kicker">STEP 03</span><h2>检查结果</h2></div>
            <div className="blind-check-panel-actions">
              <button type="button" className="blind-check-secondary" onClick={() => void runCheck()} disabled={!state.file || busy !== null}>
                {busy === 'check' ? '检查中…' : '重新检查'}
              </button>
              <button type="button" className="blind-check-secondary" onClick={() => void runReview()} disabled={!checkReady || busy !== null}>
                {busy === 'review' ? 'AI 复核中…' : reviewValid ? '重新复核' : 'AI 复核'}
              </button>
              <button type="button" className="primary-action" onClick={() => changeStep('fix')} disabled={!checkReady || busy !== null}>下一步：自动修复</button>
            </div>
          </div>
          {busy === 'review' && (
            <div className="blind-check-warning">AI 正在对照招标文件复核，通常需要几分钟，请勿关闭页面。</div>
          )}
          {!state.file && <div className="blind-check-empty">请先选择要检查的投标文件。</div>}
          {state.file && result.status === 'idle' && !state.resultStale && (
            <div className="blind-check-empty">
              <strong>还没有检查结果</strong>
              <p>当前预设：{activePreset?.name || '-'}。点击「重新检查」运行程序检查。</p>
            </div>
          )}
          {state.resultStale && (
            <div className="blind-check-warning">文件、格式预设或敏感词已变化，之前的检查结果已失效，请重新检查。</div>
          )}
          {result.status === 'error' && !state.resultStale && (
            <div className="blind-check-error">
              <strong>检查失败</strong>
              <pre>{result.error || '暗标合规检查失败'}</pre>
            </div>
          )}
          {result.status === 'success' && !state.resultStale && (
            <>
              <div className="blind-check-result-meta">
                <span>预设：{result.presetName || activePreset?.name || '-'}</span>
                {result.stats && <span>段落 {result.stats.paragraphs} · 表格 {result.stats.tables} · 图片 {result.stats.images} · 检查项 {result.stats.rulesChecked} · 耗时 {formatDuration(result.stats.durationMs)}</span>}
              </div>
              {review?.status === 'error' && review.inputSignature === state.currentSignature && (
                <div className="blind-check-error">
                  <strong>AI 复核失败</strong>
                  <pre>{review.error || 'AI 复核失败'}</pre>
                </div>
              )}
              {review?.status === 'success' && !reviewValid && (
                <div className="blind-check-warning">之前的 AI 复核结果已失效，请重新复核。</div>
              )}
              <SummaryCards summary={activeSummary} />
              {reviewValid && aiReview && (
                <>
                  <section className="blind-check-review-summary">
                    <div className="blind-check-review-summary-head">
                      <strong>AI 复核结论</strong>
                      <span>
                        条款 {aiReview.clauses.length} 条 · 候选判定 {Object.keys(aiReview.verdicts || {}).length} 项 · AI 补充问题 {aiReview.issues.length} 项
                      </span>
                    </div>
                    <p>{aiReview.summary}</p>
                    {!aiReview.hasTender && (
                      <div className="blind-check-warning">未找到招标文件正文，本次复核只依据格式预设与程序检查结果。</div>
                    )}
                  </section>
                  <ClauseList clauses={aiReview.clauses} />
                </>
              )}
              {result.ruleErrors && result.ruleErrors.length > 0 && (
                <div className="blind-check-warning">
                  <strong>部分规则执行失败</strong>
                  <ul>{result.ruleErrors.map((message, index) => <li key={index}>{message}</li>)}</ul>
                </div>
              )}
              <nav className="blind-check-result-tabs" aria-label="问题分类">
                {RESULT_TABS.map((tab) => {
                  const count = tab.id === 'all'
                    ? (reviewValid ? finalIssues.reduce((sum, issue) => sum + issue.count, 0) : groups.reduce((sum, group) => sum + group.count, 0))
                    : categoryCounts[tab.id] || 0;
                  if (tab.id !== 'all' && count === 0) return null;
                  return (
                    <button type="button" key={tab.id} className={resultTab === tab.id ? 'is-active' : ''} onClick={() => changeResultTab(tab.id)}>
                      {tab.label}<span>{count}</span>
                    </button>
                  );
                })}
              </nav>
              {reviewValid && aiReview ? (
                <IssueList issues={filteredIssues} emptyText={activeSummary?.total ? '该分类没有问题。' : '未发现问题。'} />
              ) : (
                <FindingGroupList groups={filteredGroups} emptyText={result.summary?.total ? '该分类没有问题。' : '未发现问题。'} />
              )}
            </>
          )}
        </section>
      )}

      {step === 'fix' && !loading && (
        <section className="blind-check-panel">
          <div className="blind-check-panel-head">
            <div><span className="section-kicker">STEP 04</span><h2>自动修复</h2></div>
            <p>修复在副本上进行，原文件不改动；未勾选的规则不会修改。</p>
          </div>
          {!state.file && <div className="blind-check-empty">请先选择文件并完成检查。</div>}
          {state.file && !checkReady && (
            <div className="blind-check-warning">请先在「检查结果」完成当前文件与预设的检查；检查条件变化后需重新检查才能修复。</div>
          )}
          {state.file && (
            <>
              <section className="blind-check-fix-mode">
                <div className="blind-check-fix-mode-head">
                  <strong>修复方式</strong>
                  <small>
                    {reviewValid
                      ? 'AI 修复会在程序修复后继续处理文字级问题（替换文字、删除段落、清除图片替代文字），并按复查结果逐条对账。'
                      : '需先在检查结果完成当前文件与预设的 AI 复核，才能选择 AI 修复。'}
                  </small>
                </div>
                <div className="blind-check-fix-mode-options" role="radiogroup" aria-label="修复方式">
                  <label>
                    <input type="radio" name="blind-check-fix-mode" checked={!aiFixActive} onChange={() => toggleAiFix(false)} disabled={!fixEditable || busy !== null} />
                    仅程序修复
                  </label>
                  <label className={!reviewValid ? 'is-disabled' : ''}>
                    <input type="radio" name="blind-check-fix-mode" checked={aiFixActive} onChange={() => toggleAiFix(true)} disabled={!fixEditable || busy !== null || !reviewValid} />
                    程序修复 + AI 修复
                  </label>
                </div>
              </section>
              <section className="blind-check-preset-section">
                <div className="blind-check-preset-section-head">
                  <strong>修复项</strong>
                  <small>已开启 {fixRuleCount} 项；显示最终问题清单中对应规则的处数，未勾选的可修复项不会改动。</small>
                </div>
                <div className="blind-check-fix-groups">
                  {fixGroups.map((group) => (
                    <div className="blind-check-fix-group" key={group.id}>
                      <div className="blind-check-fix-group-head">
                        <strong>{group.title}</strong>
                        <small>{group.description}</small>
                      </div>
                      {group.items.map((item) => {
                        const count = ruleCounts[item.ruleId] || 0;
                        const checked = state.fixRules.includes(item.ruleId);
                        return (
                          <label className="blind-check-fix-row" key={item.ruleId}>
                            <input type="checkbox" checked={checked} onChange={(event) => toggleFixRule(item.ruleId, event.target.checked)} disabled={!fixEditable || busy !== null} />
                            <span>
                              <strong>{item.label}</strong>
                              <small>{item.hint}</small>
                            </span>
                            <em className={count ? 'has-issues' : ''}>{count ? `当前 ${count} 处` : '未发现'}</em>
                          </label>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </section>
              <div className="blind-check-panel-footer blind-check-fix-footer">
                <button type="button" className="primary-action" onClick={() => void runFix()} disabled={!checkReady || busy !== null || (state.fixRules.length === 0 && !aiFixActive)}>
                  {busy === 'fix'
                    ? (aiFixActive ? '正在程序修复与 AI 修复，请稍候…' : '正在修复，请稍候…')
                    : fixResult.status === 'success' && !state.fixStale ? '重新修复' : '开始修复'}
                </button>
                {state.fixedDocumentAvailable && !state.fixStale && (
                  <button type="button" className="blind-check-secondary" onClick={() => void downloadFixed()} disabled={busy !== null}>
                    {busy === 'download' ? '下载中…' : '下载修复副本'}
                  </button>
                )}
              </div>
              {busy === 'fix' && <div className="blind-check-notice">自动修复与修复后复查在服务器端运行{aiFixActive ? '；AI 修复通常需要几分钟' : ''}，请勿关闭页面。</div>}
              {fixResult.status === 'error' && !state.fixStale && (
                <div className="blind-check-error">
                  <strong>修复失败（原文件未改动）</strong>
                  <pre>{fixResult.error || '暗标自动修复失败'}</pre>
                </div>
              )}
              {state.fixStale && fixResult.status === 'success' && (
                <div className="blind-check-warning">文件、格式预设或敏感词已变化，之前的修复结果已失效，请重新检查后再修复。</div>
              )}
              {fixResult.status === 'success' && !state.fixStale && (
                <section className="blind-check-fix-result">
                  <div className="blind-check-result-meta">
                    <strong>修复结果</strong>
                    <span>修复前（本次范围）→ 修复后待人工处理（含新出现的问题）</span>
                  </div>
                  <div className="blind-check-fix-summary">
                    <SummaryCards summary={fixResult.beforeSummary || null} />
                    <div className="blind-check-arrow">→</div>
                    <SummaryCards summary={fixResult.afterSummary || null} />
                  </div>
                  {fixResult.fixes && Object.keys(fixResult.fixes).length > 0 && (
                    <div className="blind-check-fix-counts">
                      {Object.entries(fixResult.fixes).filter(([, count]) => count > 0).map(([ruleId, count]) => (
                        <span key={ruleId}>{fixRuleName(ruleId)}<strong>{count} 处</strong></span>
                      ))}
                    </div>
                  )}
                  {fixResult.validation?.checked && (
                    <p className="blind-check-validation">修复副本已通过 Word 结构校验（原错误 {fixResult.validation.originalErrors} → 修复后 {fixResult.validation.fixedErrors}）。</p>
                  )}
                  {fixResult.notes && fixResult.notes.length > 0 && (
                    <ul className="blind-check-notes">{fixResult.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
                  )}
                  {fixResult.agent?.status === 'success' && (
                    <div className="blind-check-notice">
                      <strong>AI 处理</strong>
                      <p>{fixResult.agent.summary || 'AI 修复已完成，处理结论以复查对账结果为准。'}</p>
                    </div>
                  )}
                  {fixResult.agent?.status === 'error' && (
                    <div className="blind-check-warning">
                      <strong>AI 修复未完成</strong>
                      <p>{fixResult.agent.error || 'AI 修复失败，程序修复已完成的修改仍然保留。'}</p>
                    </div>
                  )}
                  {fixResult.agent?.status === 'skipped' && (
                    <div className="blind-check-notice">AI 修复未执行：{fixResult.agent.reason || '程序修复后没有需要 AI 处理的问题'}</div>
                  )}
                  <h3>本次修复范围内仍需人工处理的问题</h3>
                  {fixResult.items
                    ? <FixItemList items={fixResult.items} />
                    : <FindingGroupList groups={fixGroupsRemaining} emptyText="修复后未发现剩余问题。" />}
                </section>
              )}
            </>
          )}
        </section>
      )}

      <input
        ref={tenderFileInputRef}
        type="file"
        accept=".pdf,.docx,.doc,.txt,.md,.markdown"
        style={{ display: 'none' }}
        aria-label="选择本地招标文件"
        onChange={(event) => void handleTenderFileChosen(event.target.files?.[0] || null)}
      />

      {sourceDialogOpen && (
        <div className="blind-check-source-backdrop" role="presentation" onMouseDown={closeSourceDialog}>
          <div
            className="blind-check-source-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="blind-check-source-title"
            aria-describedby="blind-check-source-description"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div>
              <span className="section-kicker">格式预设</span>
              <h3 id="blind-check-source-title">从招标文件生成预设</h3>
            </div>
            <p id="blind-check-source-description">AI 读取招标文件里的排版要求，生成一份新的「我的预设」。请选择招标文件来源：</p>
            <div className="blind-check-source-options">
              <button
                type="button"
                className="blind-check-source-option"
                disabled={tenderSourcesLoading || !tenderSources?.technicalPlan.available}
                onClick={() => void extractPreset('technical-plan')}
              >
                <span className="blind-check-source-icon">技术</span>
                <span className="blind-check-source-text">
                  <strong>使用技术方案中的招标文件</strong>
                  <small title={tenderSources?.technicalPlan.fileName || undefined}>
                    {tenderSourcesLoading
                      ? '正在读取技术方案…'
                      : tenderSources?.technicalPlan.available
                        ? tenderSources.technicalPlan.fileName
                        : '技术方案中还没有上传招标文件'}
                  </small>
                </span>
                <span className="blind-check-source-arrow" aria-hidden="true">›</span>
              </button>
              <button
                type="button"
                className="blind-check-source-option"
                onClick={() => tenderFileInputRef.current?.click()}
              >
                <span className="blind-check-source-icon">本地</span>
                <span className="blind-check-source-text">
                  <strong>选择本地招标文件</strong>
                  <small>支持 PDF、Word、TXT、Markdown</small>
                </span>
                <span className="blind-check-source-arrow" aria-hidden="true">›</span>
              </button>
            </div>
            <div className="blind-check-source-footer">
              <button type="button" className="blind-check-secondary" onClick={closeSourceDialog}>取消</button>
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
