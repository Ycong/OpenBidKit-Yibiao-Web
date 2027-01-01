import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card } from '../../../shared/ui/primitives';
import {
  aiDiagnosticsApi,
  type AiDiagnosticAttempt,
  type AiDiagnosticRun,
} from '../../../shared/api/ai-diagnostics';

type DiagnosisTone = 'success' | 'warning' | 'danger' | 'info';

const STATUS_PILL = 'self-start rounded-full border px-2.5 py-1 text-xs font-extrabold';
const STATUS_PILL_TONE: Record<DiagnosisTone, string> = {
  success: 'border-[color:var(--status-success)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
  warning: 'border-[color:var(--status-warning)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  danger: 'border-[var(--status-danger-bg)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  info: 'border-brand-subtle bg-brand-subtle text-brand',
};

interface DiagnosisSummary {
  tone: DiagnosisTone;
  title: string;
  reason: string;
  impact: string;
  actions: string[];
  primaryIssue?: string;
}

const STATUS_LABEL: Record<string, string> = {
  success: '成功',
  error: '失败',
  degraded: '已降级',
  running: '运行中',
};

const TASK_LABEL: Record<string, string> = {
  'global-facts-generation': 'STEP04 全局事实设定',
  'outline-generation': 'STEP03 目录生成',
  'bid-analysis': 'STEP02 招标文件解析',
  'content-generation': 'STEP05 正文生成',
  'export-word': 'Word 导出',
};

const STAGE_LABEL: Record<string, string> = {
  request: '请求模型',
  response: '模型响应',
  parse: '解析 JSON',
  normalize: '结构整理',
  validate: '字段校验',
  repair: '自动修复',
  fallback: '安全降级',
  complete: '完成',
};

const PHASE_LABEL: Record<string, string> = {
  primary: '主请求',
  repair: '修复请求',
};

function labelTask(run: AiDiagnosticRun | null | undefined): string {
  if (!run) return 'AI 任务';
  return TASK_LABEL[run.taskType || ''] || run.taskType || run.operation || 'AI 任务';
}

function labelStatus(status: string | undefined, degraded?: boolean): string {
  if (degraded) return '已降级';
  return STATUS_LABEL[status || ''] || status || '未知';
}

function statusTone(run: AiDiagnosticRun): DiagnosisTone {
  if (run.status === 'error') return 'danger';
  if (run.degraded || run.status === 'degraded') return 'warning';
  if (run.status === 'success') return 'success';
  return 'info';
}

function formatDate(value?: string): string {
  if (!value) return '-';
  return new Date(value).toLocaleString('zh-CN');
}

function durationText(run: AiDiagnosticRun): string {
  if (!run.finishedAt) return '未完成';
  const ms = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '-';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${Math.round(ms / 1000)}秒`;
  return `${Math.round(ms / 60000)}分钟`;
}

function getIssues(run: AiDiagnosticRun | null): Array<{ code?: string; stage?: string; message?: string; path?: string }> {
  if (!run?.attempts?.length) return [];
  return run.attempts.flatMap((attempt) => attempt.issues || []);
}

function firstProblemAttempt(run: AiDiagnosticRun | null): AiDiagnosticAttempt | undefined {
  return run?.attempts?.find((attempt) => attempt.status === 'error' || (attempt.issues || []).length > 0);
}

function explainIssue(run: AiDiagnosticRun, attempt?: AiDiagnosticAttempt): string {
  const issue = attempt?.issues?.[0] || getIssues(run)[0];
  const stage = issue?.stage || attempt?.stage || run.stage;
  const message = issue?.message || run.errorMessage || '';
  const code = issue?.code || run.errorCode || '';
  const text = `${code} ${message}`.toLowerCase();

  if (text.includes('json') || stage === 'parse') return '模型返回内容不是系统要求的 JSON 结构，导致解析失败。';
  if (stage === 'validate') return '模型返回结构已解析，但缺少必填字段或关键字段为空，未通过系统校验。';
  if (stage === 'normalize') return '模型返回结构不够稳定，系统整理后仍不满足统一格式。';
  if (stage === 'repair') return '系统已尝试让模型自动修复结果，但修复结果仍不可用。';
  if (stage === 'request' || text.includes('http') || text.includes('timeout')) return '模型服务请求阶段出现异常，可能是模型接口、网络或限流问题。';
  if (run.degraded || run.status === 'degraded') return '模型结果不完全可靠，系统已使用安全兜底结果完成任务。';
  if (message) return message;
  return '系统记录到异常阶段，但没有更详细的错误消息。';
}

function buildDiagnosis(run: AiDiagnosticRun | null): DiagnosisSummary | null {
  if (!run) return null;
  const task = labelTask(run);
  const attempt = firstProblemAttempt(run);
  const issue = attempt?.issues?.[0] || getIssues(run)[0];
  const primaryIssue = issue ? `${issue.code || 'AI_DIAGNOSTIC'}：${issue.message || '未记录详细说明'}` : undefined;

  if (run.status === 'error') {
    return {
      tone: 'danger',
      title: `${task}失败，需要处理后重试`,
      reason: explainIssue(run, attempt),
      impact: `本次 ${task} 没有正常完成，相关结果可能未落库或停留在上一次结果。`,
      actions: [
        '先查看下方“异常阶段”和脱敏失败响应，确认是模型格式问题、接口问题还是校验问题。',
        '如果是偶发模型格式错误，可重新运行当前步骤；如果连续失败，建议切换模型或调整对应提示词。',
        '把诊断编号复制给技术人员，可直接定位这次任务的 trace。',
      ],
      primaryIssue,
    };
  }

  if (run.degraded || run.status === 'degraded') {
    return {
      tone: 'warning',
      title: `${task}已安全降级完成，建议人工复核`,
      reason: explainIssue(run, attempt),
      impact: `系统没有中断流程，但 ${task} 使用了兜底结果；内容可用性取决于人工复核。`,
      actions: [
        '回到对应步骤检查生成结果，重点看是否有空字段、事实遗漏或明显不符合招标文件的内容。',
        '如果结果可接受，可以继续后续流程；如果关键事实缺失，建议重新运行或换模型后再生成。',
        '保留诊断编号，便于后续比对同类项目是否频繁降级。',
      ],
      primaryIssue,
    };
  }

  if (run.status === 'success') {
    return {
      tone: 'success',
      title: `${task}已正常完成`,
      reason: '系统未记录阻断性异常，模型结果通过了解析、整理和校验流程。',
      impact: `本次 ${task} 已完成，通常无需在诊断台继续处理。`,
      actions: [
        '如业务结果仍不理想，优先回到对应步骤检查招标文件、目录或提示词配置。',
        '诊断台可作为留痕，用于确认这次不是模型接口或 JSON 结构失败。',
      ],
    };
  }

  return {
    tone: 'info',
    title: `${task}仍在运行或状态未结束`,
    reason: '任务还没有结束，诊断结论可能会继续变化。',
    impact: `当前 ${task} 暂无最终结论。`,
    actions: ['稍后点击刷新查看最新状态。'],
  };
}

function tryStringify(value: unknown): string {
  if (!value) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function AiDiagnosticsPanel() {
  const [runs, setRuns] = useState<AiDiagnosticRun[]>([]);
  const [selected, setSelected] = useState<AiDiagnosticRun | null>(null);
  const [content, setContent] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await aiDiagnosticsApi.list({ pageSize: 50 });
      setRuns(result.items);
      if (!selected && result.items[0]) setSelected(result.items[0]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 AI 任务诊断失败');
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => { void load(); }, [load]);

  const open = async (run: AiDiagnosticRun) => {
    setDetailLoading(true);
    setError(null);
    try {
      setSelected(await aiDiagnosticsApi.detail(run.traceId));
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取诊断详情失败');
    } finally {
      setDetailLoading(false);
    }
  };

  const loadContent = async (run: AiDiagnosticRun, attemptId: string) => {
    const value = await aiDiagnosticsApi.content(run.traceId, attemptId);
    setContent((prev) => ({ ...prev, [attemptId]: value.content }));
  };

  const copyTrace = async () => {
    if (!selected?.traceId) return;
    await navigator.clipboard?.writeText(selected.traceId);
  };

  const stats = useMemo(() => {
    const total = runs.length;
    const errors = runs.filter((run) => run.status === 'error').length;
    const degraded = runs.filter((run) => run.degraded || run.status === 'degraded').length;
    const success = runs.filter((run) => run.status === 'success').length;
    return { total, errors, degraded, success };
  }, [runs]);

  const diagnosis = useMemo(() => buildDiagnosis(selected), [selected]);

  return (
    <Card className="flex flex-col gap-4 overflow-hidden pb-5 min-[861px]:pb-9">
      <div className="flex items-center gap-3 px-5 py-5 min-[861px]:px-9">
        <span className="h-6 w-1 shrink-0 rounded-full bg-brand" />
        <h3 className="text-lg font-semibold text-ink">AI 任务诊断</h3>
      </div>

      <div className="mx-5 flex flex-col items-start justify-between gap-[18px] rounded-lg border border-brand-subtle bg-surface p-5 shadow-sm min-[861px]:mx-9 min-[901px]:flex-row min-[901px]:items-center">
        <div>
          <h3 className="mb-1.5 text-xl font-semibold text-ink">管理员诊断台</h3>
          <p className="m-0 text-sm leading-[1.65] text-ink-secondary">把后台 AI 任务的失败、降级和修复过程翻译成可处理的结论；失败响应已脱敏，最多保留 7 天。</p>
        </div>
        <Button variant="secondary" size="lg" onClick={() => void load()}>{loading ? '刷新中…' : '刷新记录'}</Button>
      </div>

      <div className="mx-5 grid grid-cols-1 gap-3 min-[861px]:mx-9 min-[901px]:grid-cols-2 min-[1101px]:grid-cols-4">
        <span className="rounded-lg border border-line bg-surface px-3.5 py-3 text-ink-secondary"><strong className="mr-1.5 text-[22px] font-semibold text-brand">{stats.total}</strong> 最近记录</span>
        <span className="rounded-lg border border-line bg-surface px-3.5 py-3 text-ink-secondary"><strong className="mr-1.5 text-[22px] font-semibold text-[var(--status-success)]">{stats.success}</strong> 正常</span>
        <span className="rounded-lg border border-line bg-surface px-3.5 py-3 text-ink-secondary"><strong className="mr-1.5 text-[22px] font-semibold text-[var(--status-warning)]">{stats.degraded}</strong> 降级</span>
        <span className="rounded-lg border border-line bg-surface px-3.5 py-3 text-ink-secondary"><strong className="mr-1.5 text-[22px] font-semibold text-[var(--status-danger)]">{stats.errors}</strong> 失败</span>
      </div>

      {error && <div className="mx-5 rounded-lg border border-[var(--status-danger-bg)] bg-[var(--status-danger-bg)] px-3.5 py-3 text-[var(--status-danger)] min-[861px]:mx-9">{error}</div>}

      <div className="mx-5 grid min-h-[560px] overflow-hidden rounded-lg border border-line bg-surface shadow-sm min-[861px]:mx-9 min-[1200px]:h-[640px] min-[1200px]:grid-cols-[minmax(320px,360px)_minmax(0,1fr)]">
        <div className="min-h-0 overflow-auto bg-surface max-[1199px]:max-h-[300px] max-[1199px]:border-b max-[1199px]:border-line min-[1200px]:border-r min-[1200px]:border-line">
          <div className="sticky top-0 z-[1] flex items-center justify-between gap-3 border-b border-line bg-surface p-4 backdrop-blur-sm">
            <strong className="text-ink">最近 AI 任务</strong>
            <small className="text-xs text-ink-muted">点击查看结论</small>
          </div>
          {runs.map((run) => (
            <button
              key={run.traceId}
              type="button"
              className={`m-2.5 flex w-[calc(100%-20px)] cursor-pointer flex-col gap-2 rounded-lg border p-3.5 text-left text-inherit transition-colors ${selected?.traceId === run.traceId ? 'border-brand-subtle bg-surface shadow-sm' : 'border-transparent bg-surface-subtle hover:border-brand-subtle hover:bg-surface hover:shadow-sm'}`}
              onClick={() => void open(run)}
            >
              <div className="flex min-w-0 items-start justify-between gap-3">
                <strong className="min-w-0 truncate text-ink" title={labelTask(run)}>{labelTask(run)}</strong>
                <span className={`${STATUS_PILL} shrink-0 ${STATUS_PILL_TONE[statusTone(run)]}`}>{labelStatus(run.status, run.degraded)}</span>
              </div>
              <span className="truncate text-xs text-ink-muted" title={`${run.model || '未记录模型'} · ${run.requestMode || '默认请求'}`}>{run.model || '未记录模型'} · {run.requestMode || '默认请求'}</span>
              <small className="truncate text-xs text-ink-muted">{formatDate(run.startedAt)} · {run.traceId.slice(0, 8)}</small>
            </button>
          ))}
          {!runs.length && !loading && <div className="p-5 text-center text-sm text-ink-muted">暂无 AI 诊断记录</div>}
        </div>

        <div className="min-h-0 min-w-0 overflow-auto p-[22px]">
          {!selected && <div className="p-5 text-center text-sm text-ink-muted">选择一条记录查看诊断结论</div>}
          {selected && diagnosis && (
            <>
              <div className="mb-4 flex flex-col items-stretch justify-between gap-3.5 min-[901px]:flex-row min-[901px]:items-start">
                <div>
                  <span className="text-xs font-extrabold tracking-[0.08em] text-brand">{labelTask(selected)}</span>
                  <h3 className="mb-2 mt-1 text-[22px] font-semibold text-ink">{diagnosis.title}</h3>
                </div>
                <Button variant="secondary" size="lg" onClick={() => void copyTrace()}>复制诊断编号</Button>
              </div>

              <div className="mb-3.5 grid grid-cols-1 gap-3.5 rounded-lg border border-brand-subtle bg-surface p-4 min-[1101px]:grid-cols-[minmax(0,1.35fr)_minmax(220px,0.65fr)]">
                <div className="flex flex-col gap-2">
                  <strong className="text-base text-ink">诊断结论</strong>
                  <p className="m-0 leading-[1.7] text-ink-secondary">{diagnosis.reason}</p>
                  {diagnosis.primaryIssue && <small className="text-xs text-ink-muted">{diagnosis.primaryIssue}</small>}
                </div>
                <div className="flex flex-col gap-2">
                  <strong className="text-base text-ink">影响范围</strong>
                  <p className="m-0 leading-[1.7] text-ink-secondary">{diagnosis.impact}</p>
                </div>
              </div>

              <div className="my-3.5 grid grid-cols-1 gap-2.5 min-[901px]:grid-cols-2 min-[1101px]:grid-cols-3">
                <span className="rounded-lg border border-line bg-brand-subtle p-3 text-ink-secondary"><small className="text-xs text-ink-muted">状态</small><strong className="mt-1.5 block truncate text-ink">{labelStatus(selected.status, selected.degraded)}</strong></span>
                <span className="rounded-lg border border-line bg-brand-subtle p-3 text-ink-secondary"><small className="text-xs text-ink-muted">阶段</small><strong className="mt-1.5 block truncate text-ink">{STAGE_LABEL[selected.stage] || selected.stage || '-'}</strong></span>
                <span className="rounded-lg border border-line bg-brand-subtle p-3 text-ink-secondary"><small className="text-xs text-ink-muted">模型</small><strong className="mt-1.5 block truncate text-ink">{selected.model || '-'}</strong></span>
                <span className="rounded-lg border border-line bg-brand-subtle p-3 text-ink-secondary"><small className="text-xs text-ink-muted">耗时</small><strong className="mt-1.5 block truncate text-ink">{durationText(selected)}</strong></span>
                <span className="rounded-lg border border-line bg-brand-subtle p-3 text-ink-secondary"><small className="text-xs text-ink-muted">项目 ID</small><strong className="mt-1.5 block truncate text-ink">{selected.projectId || '-'}</strong></span>
                <span className="rounded-lg border border-line bg-brand-subtle p-3 text-ink-secondary"><small className="text-xs text-ink-muted">任务 ID</small><strong className="mt-1.5 block truncate text-ink">{selected.taskId || '-'}</strong></span>
              </div>

              <div className="mb-[18px] mt-3.5 rounded-lg border border-brand-subtle bg-brand-subtle px-4.5 py-4">
                <strong className="font-extrabold text-ink">建议处理</strong>
                <ol className="mb-0 ml-0 mt-2.5 list-decimal pl-5 leading-[1.8] text-ink-secondary">
                  {diagnosis.actions.map((action) => <li key={action}>{action}</li>)}
                </ol>
              </div>

              <div className="mb-2.5 mt-[18px] flex items-center gap-2 font-extrabold text-ink">
                <strong>阶段详情</strong>
                {detailLoading && <small className="font-normal text-ink-muted">加载中…</small>}
              </div>

              {(selected.attempts || []).map((attempt) => (
                <article key={attempt.id} className={`mt-2.5 flex flex-col gap-2.5 rounded-lg border bg-surface p-3.5 ${attempt.status === 'error' ? 'border-[color:var(--status-danger)]' : 'border-line'}`}>
                  <div className="flex flex-col items-start justify-between gap-3 min-[901px]:flex-row min-[901px]:items-center">
                    <strong className="text-ink">第 {attempt.attemptNo} 次 · {PHASE_LABEL[attempt.phase] || attempt.phase}</strong>
                    <span className="text-xs text-ink-muted">{STAGE_LABEL[attempt.stage] || attempt.stage} · {labelStatus(attempt.status)}</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <span className="rounded-full border border-brand-subtle bg-brand-subtle px-2 py-1 text-xs text-ink-secondary">请求 {attempt.requestChars} 字符</span>
                    <span className="rounded-full border border-brand-subtle bg-brand-subtle px-2 py-1 text-xs text-ink-secondary">响应 {attempt.responseChars} 字符</span>
                    {attempt.createdAt && <span className="rounded-full border border-brand-subtle bg-brand-subtle px-2 py-1 text-xs text-ink-secondary">{formatDate(attempt.createdAt)}</span>}
                  </div>
                  {(attempt.issues || []).map((issue, index) => (
                    <p key={`${issue.code}-${index}`} className="m-0 leading-[1.7] text-[var(--status-warning)]">
                      <strong>{issue.code || 'AI_DIAGNOSTIC'}</strong>：{issue.message}
                      {issue.path && <small className="block text-xs text-ink-muted">位置：{issue.path}</small>}
                    </p>
                  ))}
                  {attempt.responseShape ? <details className="mt-1">
                    <summary className="cursor-pointer text-brand">查看响应结构摘要</summary>
                    <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap break-all rounded-[10px] bg-brand p-3 text-xs text-ink-secondary">{tryStringify(attempt.responseShape)}</pre>
                  </details> : null}
                  {attempt.hasFailureContent && !content[attempt.id] && (
                    <Button variant="secondary" size="lg" onClick={() => void loadContent(selected, attempt.id)}>查看脱敏失败响应</Button>
                  )}
                  {content[attempt.id] && <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap break-all rounded-[10px] bg-brand p-3 text-xs text-ink-secondary">{content[attempt.id]}</pre>}
                </article>
              ))}
            </>
          )}
        </div>
      </div>
    </Card>
  );
}
