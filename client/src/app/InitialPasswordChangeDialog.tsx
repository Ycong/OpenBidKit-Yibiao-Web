import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  canSubmitInitialPasswordChange,
  classifyInitialPasswordChangeFailure,
  getInitialPasswordRuleState,
  getInitialPasswordRuleStatusText,
  preventInitialPasswordDialogDismiss,
  shouldResetInitialPasswordDialogState,
} from '../shared/auth/initialPasswordRules';
import { Button, Field, Input } from '../shared/ui/primitives';

interface InitialPasswordChangeDialogProps {
  open: boolean;
  expiresAt: number | null;
  onSubmit(newPassword: string, confirmPassword: string): Promise<void>;
  onExpired(): void;
  onTerminalError(message: string): void;
}

const RULE_LABELS = [
  ['minLength', '至少 12 位'],
  ['uppercase', '包含大写字母'],
  ['lowercase', '包含小写字母'],
  ['number', '包含数字'],
  ['special', '包含特殊字符'],
] as const;

function InitialPasswordChangeDialog({
  open,
  expiresAt,
  onSubmit,
  onExpired,
  onTerminalError,
}: InitialPasswordChangeDialogProps) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const previousExpiresAtRef = useRef<number | null>(null);
  const newPasswordId = useId();
  const confirmPasswordId = useId();
  const ruleListId = useId();
  const mismatchId = useId();
  const serverErrorId = useId();

  const ruleState = getInitialPasswordRuleState(newPassword);
  const rulesSatisfied = Object.values(ruleState).every(Boolean);
  const confirmationMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canSubmit = canSubmitInitialPasswordChange(newPassword, confirmPassword) && !busy;
  const newPasswordDescribedBy = [ruleListId, error ? serverErrorId : null].filter(Boolean).join(' ');
  const confirmPasswordDescribedBy = [
    ruleListId,
    confirmationMismatch ? mismatchId : null,
    error ? serverErrorId : null,
  ].filter(Boolean).join(' ');

  useLayoutEffect(() => {
    const previousExpiresAt = previousExpiresAtRef.current;
    previousExpiresAtRef.current = expiresAt;
    if (!shouldResetInitialPasswordDialogState(open, previousExpiresAt, expiresAt)) return;
    setNewPassword('');
    setConfirmPassword('');
    setShowNewPassword(false);
    setShowConfirmPassword(false);
    setBusy(false);
    setError('');
  }, [expiresAt, open]);

  useEffect(() => {
    if (!open || expiresAt === null) return undefined;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      onExpired();
      return undefined;
    }
    const timer = window.setTimeout(onExpired, remaining);
    return () => window.clearTimeout(timer);
  }, [expiresAt, onExpired, open]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit(newPassword, confirmPassword);
    } catch (submitError) {
      const response = (submitError as { response?: { status?: number; data?: { error?: unknown } } })?.response;
      const failure = classifyInitialPasswordChangeFailure(
        response?.status,
        response?.data?.error,
        submitError instanceof Error ? submitError.message : '',
      );
      if (failure.terminal) {
        onTerminalError(failure.message);
        return;
      }
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[calc(100vw-32px)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-line bg-surface-elevated p-5 shadow-lg focus:outline-none"
          onEscapeKeyDown={preventInitialPasswordDialogDismiss}
          onPointerDownOutside={preventInitialPasswordDialogDismiss}
        >
          <div>
            <span className="text-xs font-medium text-brand">安全初始化</span>
            <Dialog.Title className="mt-1 text-base font-semibold text-ink">首次登录必须修改密码</Dialog.Title>
            <Dialog.Description className="mt-1 text-[13px] leading-[1.6] text-ink-secondary">
              默认凭据仅用于验证身份，不能进入系统。请设置符合安全要求的新密码后继续。
            </Dialog.Description>
          </div>

          <form className="flex flex-col gap-4" onSubmit={(event) => void handleSubmit(event)}>
            <div className="flex flex-col gap-3">
              <Field label="新密码" htmlFor={newPasswordId}>
                <div className="relative">
                  <Input
                    id={newPasswordId}
                    autoFocus
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    placeholder="请输入新密码"
                    autoComplete="new-password"
                    aria-describedby={newPasswordDescribedBy}
                    aria-invalid={(newPassword.length > 0 && !rulesSatisfied) || Boolean(error)}
                    className="pr-14"
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-xs font-medium text-brand hover:underline"
                    onClick={() => setShowNewPassword((visible) => !visible)}
                    aria-label={showNewPassword ? '隐藏新密码' : '显示新密码'}
                    aria-pressed={showNewPassword}
                  >
                    {showNewPassword ? '隐藏' : '显示'}
                  </button>
                </div>
              </Field>

              <Field label="确认新密码" htmlFor={confirmPasswordId}>
                <div className="relative">
                  <Input
                    id={confirmPasswordId}
                    type={showConfirmPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    placeholder="请再次输入新密码"
                    autoComplete="new-password"
                    aria-describedby={confirmPasswordDescribedBy}
                    aria-invalid={confirmationMismatch || Boolean(error)}
                    className="pr-14"
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-xs font-medium text-brand hover:underline"
                    onClick={() => setShowConfirmPassword((visible) => !visible)}
                    aria-label={showConfirmPassword ? '隐藏确认密码' : '显示确认密码'}
                    aria-pressed={showConfirmPassword}
                  >
                    {showConfirmPassword ? '隐藏' : '显示'}
                  </button>
                </div>
              </Field>
            </div>

            <ul
              id={ruleListId}
              className="grid grid-cols-2 gap-1.5 rounded-md border border-line bg-surface-subtle px-3 py-2 text-xs"
              aria-label="新密码要求"
              aria-live="polite"
            >
              {RULE_LABELS.map(([rule, label]) => (
                <li key={rule} className={ruleState[rule] ? 'text-[var(--status-success)]' : 'text-ink-muted'}>
                  {getInitialPasswordRuleStatusText(ruleState[rule])}：{label}
                </li>
              ))}
            </ul>

            {(confirmationMismatch || error) && (
              <div className="flex flex-col gap-1 text-xs text-[var(--status-danger)]" role="alert" aria-atomic="true">
                {confirmationMismatch && <p id={mismatchId}>两次输入的密码不一致</p>}
                {error && <p id={serverErrorId}>{error}</p>}
              </div>
            )}

            <Button type="submit" loading={busy} disabled={!canSubmit} className="w-full">
              修改密码并进入系统
            </Button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default InitialPasswordChangeDialog;
