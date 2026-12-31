import { useEffect, useRef, useState } from 'react';

// 所有确认弹窗共用的自动采用设置。Web 端没有 Electron 主进程配置器，
// 以 localStorage 持久化并广播给同页/跨标签页的确认弹窗。
export const AUTO_CONFIRMATION_DELAY_MS = 8_000;

/** 服务端声明 auto_answer=false 时只展示推荐项，禁止前端倒计时自动提交。 */
export function isAutoAnswerAllowed(question: { auto_answer?: boolean } | null | undefined): boolean {
  return question?.auto_answer !== false;
}

const STORAGE_KEY = 'yibiao.agent_auto_answer_enabled';
const CHANGE_EVENT = 'yibiao:auto-confirmation-change';

export function readAutoConfirmationEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeAutoConfirmationEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    /* 写入失败仍允许调用方更新当前页面状态 */
  }
}

function notifyAutoConfirmationChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    /* 非浏览器环境无需广播 */
  }
}

/** 读取全局自动确认开关；默认关闭，只有用户主动开启后才倒计时。 */
export function useAutoConfirmation(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const [enabled, setEnabledState] = useState(readAutoConfirmationEnabled);

  useEffect(() => {
    const sync = () => setEnabledState(readAutoConfirmationEnabled());
    window.addEventListener('storage', sync);
    window.addEventListener(CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(CHANGE_EVENT, sync);
    };
  }, []);

  const setEnabled = (next: boolean) => {
    writeAutoConfirmationEnabled(next);
    setEnabledState(next);
    notifyAutoConfirmationChanged();
  };

  return { enabled, setEnabled };
}

export interface AutoConfirmationCountdownOptions {
  /** 当前确认项是否允许自动提交（例如 Agent 有推荐项、或商务审阅已有可保存内容）。 */
  active: boolean;
  /** 确认项标识；同一项内重新开始时改变它即可重置计时。 */
  resetKey: string | number | null;
  /** 服务端/外部给定的截止时间（ISO 或毫秒时间戳）；缺省时从当前时刻起算 delayMs。 */
  deadline?: string | number | null;
  delayMs?: number;
  onTimeout: () => void;
}

/** 可选自动采用倒计时：只负责倒计时与到点回调，不决定推荐项或提交内容。 */
export function useAutoConfirmationCountdown({
  active,
  resetKey,
  deadline,
  delayMs = AUTO_CONFIRMATION_DELAY_MS,
  onTimeout,
}: AutoConfirmationCountdownOptions): { seconds: number; deadlineAt: number | null } {
  const [deadlineAt, setDeadlineAt] = useState<number | null>(null);
  const [seconds, setSeconds] = useState(0);
  const firedKeyRef = useRef<string>('');
  const onTimeoutRef = useRef(onTimeout);
  const key = String(resetKey ?? '');

  useEffect(() => {
    onTimeoutRef.current = onTimeout;
  }, [onTimeout]);

  useEffect(() => {
    firedKeyRef.current = key;
  }, [key]);

  useEffect(() => {
    if (!active) {
      setDeadlineAt(null);
      setSeconds(0);
      return;
    }
    const parsed = typeof deadline === 'number' ? deadline : deadline ? Date.parse(deadline) : NaN;
    setDeadlineAt(Number.isFinite(parsed) ? parsed : Date.now() + delayMs);
  }, [active, key, deadline, delayMs]);

  useEffect(() => {
    if (!active || deadlineAt === null) {
      setSeconds(0);
      return;
    }
    const tick = () => {
      const remainingMs = deadlineAt - Date.now();
      setSeconds(Math.max(0, Math.ceil(remainingMs / 1000)));
      if (remainingMs <= 0 && firedKeyRef.current === key) {
        firedKeyRef.current = `${key}:fired`;
        onTimeoutRef.current();
      }
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [active, deadlineAt, key]);

  return { seconds, deadlineAt };
}
