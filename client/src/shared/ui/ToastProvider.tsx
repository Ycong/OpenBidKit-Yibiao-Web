import * as Toast from '@radix-ui/react-toast';
import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { Button } from './primitives/Button';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastAction {
  label: string;
  onClick?: () => void | Promise<void>;
  close?: boolean;
  variant?: 'primary' | 'secondary';
}

export interface ToastOptions {
  title?: string;
  duration?: number;
  persistent?: boolean;
  actions?: ToastAction[];
}

interface ToastItem {
  id: number;
  title?: string;
  message: string;
  type: ToastType;
  duration: number;
  actions?: ToastAction[];
}

interface ToastContextValue {
  showToast: (message: string, type?: ToastType, options?: ToastOptions) => number;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let toastId = 0;

const toastTitleMap: Record<ToastType, string> = {
  success: '完成',
  error: '出错了',
  info: '提示',
};

const getToastDuration = (type: ToastType) => (type === 'error' ? 5000 : 2000);
const persistentToastDuration = 2147483647;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const showToast = useCallback((message: string, type: ToastType = 'info', options: ToastOptions = {}) => {
    const id = ++toastId;
    setToasts((prev) => [
      ...prev,
      {
        id,
        title: options.title,
        message,
        type,
        duration: options.persistent ? persistentToastDuration : options.duration || getToastDuration(type),
        actions: options.actions,
      },
    ]);
    return id;
  }, []);

  const handleActionClick = useCallback((item: ToastItem, action: ToastAction) => {
    const shouldClose = action.close !== false;
    try {
      const result = action.onClick?.();
      if (result && typeof (result as Promise<void>).then === 'function') {
        void (result as Promise<void>)
          .catch((error) => console.warn('Toast 操作执行失败', error))
          .finally(() => {
            if (shouldClose) {
              dismissToast(item.id);
            }
          });
        return;
      }
    } catch (error) {
      console.warn('Toast 操作执行失败', error);
    }

    if (shouldClose) {
      dismissToast(item.id);
    }
  }, [dismissToast]);

  const value = useMemo(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      <Toast.Provider swipeDirection="right">
        {children}
        {toasts.map((item) => (
          <Toast.Root
            className={[
              'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1.5 rounded-lg border border-line bg-surface py-3 pl-[18px] pr-3.5 text-ink shadow-[var(--yb-shadow-sm)] backdrop-blur-md',
              'data-[state=open]:animate-[toast-slide-in_180ms_cubic-bezier(0.16,1,0.3,1)] data-[state=closed]:animate-[toast-hide_120ms_ease-in_forwards]',
              'data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=cancel]:translate-x-0 data-[swipe=cancel]:transition-transform data-[swipe=end]:animate-[toast-swipe-out_120ms_ease-out_forwards]',
              item.type === 'success' ? 'border-[var(--status-success)]' : '',
              item.type === 'error' ? 'border-[var(--status-danger)]' : '',
            ].filter(Boolean).join(' ')}
            duration={item.duration}
            key={item.id}
            onOpenChange={(open) => {
              if (!open) {
                dismissToast(item.id);
              }
            }}
          >
            <Toast.Title
              className={[
                'col-start-1 row-start-1 min-w-0 text-[15px] font-bold',
                item.type === 'success' ? 'text-[var(--status-success)]' : '',
                item.type === 'error' ? 'text-[var(--status-danger)]' : '',
                item.type === 'info' ? 'text-ink' : '',
              ].filter(Boolean).join(' ')}
            >
              {item.title || toastTitleMap[item.type]}
            </Toast.Title>
            <Toast.Description className="col-start-1 row-start-2 min-w-0 whitespace-normal break-words text-[13px] leading-[1.55] text-ink-secondary [overflow-wrap:anywhere]">
              {item.message}
            </Toast.Description>
            {item.actions?.length ? (
              <div className="col-span-2 mt-1.5 flex flex-wrap justify-end gap-2">
                {item.actions.map((action) => (
                  <Button
                    key={action.label}
                    type="button"
                    size="sm"
                    variant={action.variant === 'primary' ? 'primary' : 'secondary'}
                    onClick={() => handleActionClick(item, action)}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            ) : null}
            <Toast.Close
              className="col-start-2 row-start-1 row-span-2 flex h-7 w-7 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink"
              aria-label="关闭提示"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Toast.Close>
          </Toast.Root>
        ))}
        <Toast.Viewport className="fixed right-7 top-7 z-[80] m-0 grid w-[min(560px,calc(100vw_-_40px))] max-w-[calc(100vw_-_40px)] list-none gap-3 p-0 outline-none" />
      </Toast.Provider>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);

  if (!context) {
    throw new Error('useToast 必须在 ToastProvider 内使用');
  }

  return context;
}
