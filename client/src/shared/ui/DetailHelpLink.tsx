import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from './primitives';

export interface DetailHelpLinkProps {
  title: string;
  children: ReactNode;
  label?: string;
}

export default function DetailHelpLink({ title, children, label = '详细说明' }: DetailHelpLinkProps) {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button type="button" className="text-[13px] font-medium text-brand hover:underline">
          {label}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[calc(100vw-32px)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-line bg-surface-elevated p-5 shadow-lg focus:outline-none">
          <div className="flex items-start justify-between gap-4 border-b border-line pb-3">
            <Dialog.Title className="text-sm font-semibold text-ink">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" aria-label="关闭详细说明" className="rounded-md p-1 text-ink-muted hover:bg-surface-subtle hover:text-ink">
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description asChild>
            <div className="min-h-0 overflow-y-auto text-[13px] leading-[1.7] text-ink-secondary">{children}</div>
          </Dialog.Description>
          <div className="flex justify-end border-t border-line pt-3">
            <Dialog.Close asChild>
              <Button>知道了</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
