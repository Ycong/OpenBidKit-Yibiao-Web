import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import { useEffect, useMemo, useState } from 'react';
import type { AgentPendingQuestion } from '../../../shared/api/agent';
import { useAutoConfirmation, useAutoConfirmationCountdown } from '../../../shared/ui';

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
        <Dialog.Content className="agent-question-card">
          <div className="agent-question-head">
            <Dialog.Title>需要您确认以下问题</Dialog.Title>
            <Dialog.Description>
              {question.task_title || '提交后，后台 Agent 会继续执行当前任务。'}
            </Dialog.Description>
          </div>

          <section className="agent-question-summary">
            <p>{question.question}</p>
            {itemTitles.length > 0 && (
              <div className="agent-question-detected-items">
                <strong>检测到“{title}”章节要求 · {itemCount} 项</strong>
                <span>{itemTitles.join('、')}</span>
              </div>
            )}
          </section>

          <div className="agent-question-options" role="radiogroup" aria-label="确认选项">
            {question.options.map((option) => {
              const optionId = option.id || option.label;
              const active = selectedOptionId === optionId;
              return (
                <button
                  type="button"
                  key={optionId}
                  className={`agent-question-option${active ? ' is-active' : ''}`}
                  onClick={() => selectOption(optionId)}
                  role="radio"
                  aria-checked={active}
                  disabled={submitting}
                >
                  <span className="agent-question-radio" aria-hidden="true" />
                  <span className="agent-question-option-copy">
                    <strong>
                      {option.label}
                      {(option.recommended || optionId === recommendedOptionId) && <em>推荐</em>}
                    </strong>
                    {option.description && <small>{option.description}</small>}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="agent-question-actions">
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
              {!autoActive && (
                <span className="text-xs leading-[1.5] text-ink-muted">请人工确认后继续，确保本项目目录策略准确。</span>
              )}
            </div>
            <div className="agent-question-action-buttons">
              <button type="button" className="secondary-action" onClick={onDefer} disabled={submitting}>
                稍后处理
              </button>
              <button
                type="button"
                className="primary-action"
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
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default AgentQuestionDialog;
