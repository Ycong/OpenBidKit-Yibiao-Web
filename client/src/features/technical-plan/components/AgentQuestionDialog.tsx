import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import { useEffect, useMemo, useState } from 'react';
import type { AgentPendingQuestion } from '../../../shared/api/agent';
import { isAutoAnswerAllowed, useAutoConfirmation, useAutoConfirmationCountdown } from '../../../shared/ui';
import { Button } from '../../../shared/ui/primitives';

interface AgentQuestionDialogProps {
  question: AgentPendingQuestion | null;
  submitting?: boolean;
  onSubmit: (optionId: string) => void;
  onDefer: () => void;
}

function getMetadataRecord(question: AgentPendingQuestion | null): Record<string, unknown> {
  return question?.metadata && typeof question.metadata === 'object' && !Array.isArray(question.metadata)
    ? question.metadata as Record<string, unknown>
    : {};
}

function getRecommendedOptionId(question: AgentPendingQuestion | null): string {
  const recommended = question?.options.find((option) => option.recommended);
  return recommended?.id || question?.options[0]?.id || '';
}

function isDeferOption(option: { id?: string; label: string }): boolean {
  return option.id === 'defer' || /稍后|暂停|处理/.test(option.label || '');
}

function formatQuestionItems(question: AgentPendingQuestion | null): string[] {
  const metadata = getMetadataRecord(question);
  const items = Array.isArray(metadata.items) ? metadata.items : [];
  return items
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        const title = (item as Record<string, unknown>).title;
        return typeof title === 'string' ? title.trim() : '';
      }
      return '';
    })
    .filter(Boolean)
    .slice(0, 9);
}

function AgentQuestionDialog({ question, submitting = false, onSubmit, onDefer }: AgentQuestionDialogProps) {
  const [selectedOptionId, setSelectedOptionId] = useState('');
  const [suppressedQuestionId, setSuppressedQuestionId] = useState<string | null>(null);
  const { enabled: autoEnabled, setEnabled: setAutoEnabled } = useAutoConfirmation();
  const metadata = useMemo(() => getMetadataRecord(question), [question]);
  const itemTitles = useMemo(() => formatQuestionItems(question), [question]);
  const recommendedOptionId = useMemo(() => getRecommendedOptionId(question), [question]);
  const autoOption = question?.options.find(
    (option) => option.recommended && !option.custom && !isDeferOption(option),
  ) || null;

  useEffect(() => {
    setSelectedOptionId(getRecommendedOptionId(question));
    setSuppressedQuestionId(null);
  }, [question?.question_id]);

  const autoActive = Boolean(
    question
    && autoOption
    && isAutoAnswerAllowed(question)
    && autoEnabled
    && suppressedQuestionId !== question.question_id
    && !submitting,
  );
  const { seconds } = useAutoConfirmationCountdown({
    active: autoActive,
    resetKey: question?.question_id ?? null,
    deadline: question?.auto_answer_at ?? null,
    onTimeout: () => {
      if (!autoOption || !question || suppressedQuestionId === question.question_id) return;
      onSubmit(autoOption.id || autoOption.label);
    },
  });

  if (!question) return null;

  const title = typeof metadata.title === 'string' && metadata.title.trim() ? metadata.title.trim() : '目录策略';
  const itemCount = typeof metadata.item_count === 'number' ? metadata.item_count : itemTitles.length;
  const selectedOption = question.options.find((option) => option.id === selectedOptionId);
  const selectedIsDefer = selectedOption?.id === 'defer' || /稍后|暂停|处理/.test(selectedOption?.label || '');
  const confirmDisabled = submitting || !selectedOptionId;

  const selectOption = (optionId: string) => {
    setSelectedOptionId(optionId);
    // 用户主动选择后停止当前问题本轮自动提交，直到下一个问题再重新判断。
    setSuppressedQuestionId(question.question_id);
  };

  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[103] grid max-h-[min(760px,calc(100vh-40px))] w-[min(780px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-auto rounded-lg border border-line bg-surface p-7 text-ink shadow-[var(--yb-shadow-lg)]">
          <div className="grid gap-2">
            <Dialog.Title className="m-0 text-[22px] font-semibold leading-[1.25] tracking-[-0.02em] text-ink">需要您确认以下问题</Dialog.Title>
            <Dialog.Description className="m-0 text-[13px] text-ink-muted">
              {question.task_title || '提交后，后台 Agent 会继续执行当前任务。'}
            </Dialog.Description>
          </div>

          <section className="grid gap-3 rounded-lg border-l-[3px] border-l-brand bg-surface px-5 py-[18px]">
            <p className="m-0 text-[15px] leading-[1.75] text-ink">{question.question}</p>
            {itemTitles.length > 0 && (
              <div className="grid gap-[5px] pt-1">
                <strong className="text-[13px] text-brand">检测到“{title}”章节要求 · {itemCount} 项</strong>
                <span className="text-[13px] leading-[1.65] text-ink-secondary">{itemTitles.join('、')}</span>
              </div>
            )}
          </section>

          <div className="grid gap-2.5" role="radiogroup" aria-label="确认选项">
            {question.options.map((option) => {
              const optionId = option.id || option.label;
              const active = selectedOptionId === optionId;
              return (
                <button
                  type="button"
                  key={optionId}
                  className={`grid w-full grid-cols-[26px_minmax(0,1fr)] items-start gap-3 rounded-lg border p-4 text-left text-ink transition-[border-color,background-color,box-shadow] duration-[140ms] ${active ? 'border-brand/40 bg-brand-subtle shadow-[var(--yb-shadow-sm)]' : 'border-line bg-surface'} enabled:hover:border-brand/40 enabled:hover:bg-brand-subtle enabled:hover:shadow-[var(--yb-shadow-sm)]`}
                  onClick={() => selectOption(optionId)}
                  role="radio"
                  aria-checked={active}
                  disabled={submitting}
                >
                  <span
                    className={`relative mt-px inline-flex h-5 w-5 rounded-full border-[1.5px] bg-surface ${active ? 'border-brand' : 'border-line-strong'}`}
                    aria-hidden="true"
                  >
                    {active && <span className="absolute inset-1 rounded-full bg-brand" />}
                  </span>
                  <span className="grid gap-1.5">
                    <strong className="flex flex-wrap items-center gap-2 text-[15px] text-ink">
                      {option.label}
                      {(option.recommended || optionId === recommendedOptionId) && (
                        <em className="rounded-full bg-brand-subtle px-2 py-0.5 text-xs not-italic text-brand">推荐</em>
                      )}
                    </strong>
                    {option.description && <small className="text-[13px] leading-[1.55] text-ink-muted">{option.description}</small>}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-4 pt-1.5">
            <div className="flex min-w-0 flex-col gap-1.5">
              <label className="inline-flex items-center gap-2 text-xs text-ink-secondary">
                <Switch.Root
                  checked={autoEnabled}
                  disabled={submitting}
                  onCheckedChange={(checked) => setAutoEnabled(checked)}
                  aria-label="自动采用推荐选项"
                  className="relative h-5 w-9 shrink-0 rounded-full border border-line-strong bg-surface-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] data-[state=checked]:border-brand data-[state=checked]:bg-brand disabled:opacity-50"
                >
                  <Switch.Thumb className="block h-3.5 w-3.5 translate-x-[3px] rounded-full bg-surface shadow-sm transition-transform data-[state=checked]:translate-x-[19px]" />
                </Switch.Root>
                <span>自动采用推荐选项</span>
              </label>
              {autoActive && autoOption && (
                <small className="text-xs leading-[1.5] text-ink-muted" aria-live="polite">
                  {seconds > 0
                    ? `${seconds} 秒后自动执行“${autoOption.label}”`
                    : `即将自动执行“${autoOption.label}”`}
                </small>
              )}
              {!autoActive && question.auto_answer === false && (
                <span className="text-xs leading-[1.5] text-ink-muted">本次确认必须由您手动选择，不会自动采用推荐项。</span>
              )}
              {!autoActive && question.auto_answer !== false && (
                <span className="text-xs leading-[1.5] text-ink-muted">请人工确认后继续，确保本项目目录策略准确。</span>
              )}
            </div>
            <div className="inline-flex items-center gap-3">
              <Button variant="secondary" size="lg" type="button" onClick={onDefer} disabled={submitting}>
                稍后处理
              </Button>
              <Button
                variant="primary"
                size="lg"
                type="button"
                onClick={() => {
                  if (selectedIsDefer) {
                    onDefer();
                  } else if (selectedOptionId) {
                    onSubmit(selectedOptionId);
                  }
                }}
                disabled={confirmDisabled}
              >
                {submitting ? '正在提交...' : '确定并继续'}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default AgentQuestionDialog;
